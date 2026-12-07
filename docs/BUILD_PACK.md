# Build pack: NexaIQ Growth Platform, tenant 1 MediTEC Devices

Version 1 · 7 Dec 2026 · Items marked **VERIFY** must be checked against live docs during the build.

---

## 1. Architecture

```
   ┌──────── Vercel: web app (Next.js) ────────┐      ┌──────── Railway: worker (Node) ─────────┐
   │ /app/*  screens for Sammek + MediTEC       │      │ scheduler (croner) ─► enqueue jobs      │
   │ /rfq/meditec  public two-door intake       │      │ job loop ─► claims jobs, runs agents    │
   │ /u/[token]  unsubscribe                    │      │   Haiku 5.5: research, triage, radar    │
   │ server actions: approve, confirm, settings │      │   Sonnet 5.5: writing, fit, intake files│
   │ enqueue jobs (e.g. new intake)             │      │ connectors: openFDA, PatentsView, web,  │
   └───────────────┬────────────────────────────┘      │   verifier, Gmail, Sheets, Resend       │
                   │                                    │ /health on $PORT                        │
                   ▼                                    └───────────────┬─────────────────────────┘
        Supabase: Postgres (RLS per tenant, jobs table) · Storage · Auth ◄┘

 Buyers ──► intake page          Gmail (MediTEC outreach mailbox) ◄── drafts / replies polled by worker
 Google Sheet ◄── nightly mirror  Resend ◄── intake notifications, weekly digest (transactional only)
```

The web app never runs long work: it writes rows and enqueues jobs. The worker does every slow or scheduled task. Both share `lib/` and talk only through Postgres.

Principles: code does bulk and arithmetic; AI reads and writes language; people approve anything that leaves the building.

## 2. Stack and accounts

| Need | Choice | Notes |
|---|---|---|
| Web app | Next.js on Vercel (Hobby is enough: no crons, no long functions) | Screens, intake page, server actions. Never runs agents inline. |
| Worker | Node service on Railway (existing subscription), always on, 1 replica | Scheduler + job loop, no time limits. `railway.json` in repo. Usage on a small service should be modest (**VERIFY** in Railway's usage page after a week). |
| Database | Supabase Postgres | Extensions: `pg_trgm`, `pgcrypto`, `unaccent`. pgvector not needed in v1. |
| Files | Supabase Storage | Bucket `intake-files`, private, signed URLs only |
| Auth | Supabase Auth, magic link | Roles below |
| AI | Anthropic API | `claude-haiku-5-5`, `claude-sonnet-5-5` (see section 5) |
| Outreach mailbox | Google Workspace on a separate sending domain owned by MediTEC | Gmail API drafts + polling |
| Transactional email | Resend (already connected) | Intake confirmations, notifications, digest. Never cold outreach. |
| Contact data | Company websites first; Hunter optional | |
| Email verification | Reoon or ZeroBounce | Only `verified` addresses get drafts |
| Spam protection on intake | Cloudflare Turnstile | |
| Tracker mirror | Google Sheets API | One-way: Postgres → Sheet |
| Ownership | Per the proposal, running accounts (Anthropic, hosting) can be in MediTEC's name with spend caps. The code and repo stay NexaIQ's. | |

## 3. Tenancy, auth and roles

- `tenants` row per client; `tenants.config` holds everything client-specific (see `config/meditec.tenant.json`).
- Roles in `memberships`: `operator` (Sammek: everything, all tenants), `client_admin` (MediTEC owner), `client_approver` (MediTEC sales lead), `client_viewer`.
- RLS: a user sees rows where `tenant_id` is in their memberships. Operator role bypasses via a `is_operator()` SQL function.
- Public intake page writes through a server route with the service key, never from the browser directly.

## 4. Modules

### 4.1 Buyer discovery

**Flow:** ingest → resolve firms → signals → exclusions → score → research (Tier A) → contacts → operator review.

**Ingest (code).** Query openFDA by MediTEC's product codes (from `config.capabilities[].product_code`), not bulk files:
- `/device/registrationlisting.json?search=products.product_code:(CODE1+CODE2...)&limit=1000&skip=N`
- `/device/udi.json?search=product_codes.code:(...)` for brand and labeler names
- `/device/510k.json?search=product_code:(...)` for clearance holders
- `/device/classification.json` for code names and device class
Store raw JSON per record in `raw_fda_*` with `load_id`. Use an openFDA API key (free; higher daily limits; **VERIFY** limits). Respect `skip` caps; split code lists if a query exceeds them.

**Resolve firms (SQL + code).** One `firm` per company. Keys in order: owner/operator number → FEI → `pg_trgm` similarity ≥ 0.85 on normalised name within the same country. Similarity 0.6–0.85 goes to `firm_merge_review`, never auto-merged. Domain: from UDI/website if present, else filled by research.

**Signals (SQL view `v_firm_signals`, each 0–1):**
1. `overlap`: Σ over the firm's listed codes of MediTEC strength (config) ÷ number of firm's codes, capped at 1.
2. `buyer_type`: 1.0 relabeler / repackager / specification developer / private-label distributor; 0.7 own-brand labeler without manufacturing listed; 0.2 manufacturer only. Establishment type strings from registration (**VERIFY** exact strings).
3. `activity`: listings created since 2024-01-01, scaled (3+ = 1).
4. `brands`: distinct brand names in UDI, scaled (5+ = 1).
5. `market`: US 1.0, EU/UK 0.5, other 0.3 (config can change).

**Exclusions (before scoring):** `exclusions` table + config lists: current customers, US agent and its network, competitors, suppressed domains, inactive registrations.

**Score:** `score = 100 × Σ(w_i × signal_i) / Σ w_i`, weights from `scoring_weights` (versioned; v1 from config: overlap 35, buyer_type 30, activity 15, brands 10, market 10). Tiers: A = top 50 by score with score ≥ 60, B = next 100, C = rest. `reasons` text built in code from the signals (e.g., "Relabeler; 12 of 14 listings in codes MediTEC makes well; 3 new listings since 2024"). Stored in `firm_scores` per run.

**Research (Haiku, Tier A only, new or changed or older than 90 days).** Code fetches up to 3 pages (home, products/catalogue, about/team) with a 10 s timeout, strips to text (max 30k chars each). Agent `firm-researcher` returns claims, own-brand categories, likely buyer roles, people found. Code checks each quote is a substring of the page text; drops failures. Writes `research_claims`.

**Contacts.** Names and titles from team pages (researcher output) first; Hunter domain search as fallback if enabled. Email pattern inferred per domain; candidates verified via verifier API. Status `verified | risky | guess | invalid`. Max 2 contacts per firm, preferring sourcing, supply chain, procurement, operations, product manager titles. Only `verified` proceed to outreach.

**Operator review.** `/app/review`: each Tier A firm with score, reasons, claims (with links), contacts. Buttons: Good, Wrong fit (reason), Bad data. 10 random claims a week flagged for spot-check. Only `good` firms are eligible for outreach.

**Done when:** a run loads data, produces ~300 candidates after exclusions, a Tier A list whose reasons read sensibly, research claims all with valid quotes, ≥1 verified contact for 70% of Tier A.

### 4.2 Outreach

**Draft (Sonnet, `outreach-writer`).** Input: firm research (good claims only), contact name and role, tenant positioning line, approved claims list (each with its document), proof assets, the ask (intake link with tracking token), tone notes (approved lessons). Output: subject, body (≤ 90 words), `fact_claim_id` (which research claim it uses), `tenant_claim_ids` used. Sequence: first email + follow-up day 4 + follow-up day 10, each drafted at its due time with the thread context.

**Pre-send guard (code, `lib/guard`).** Block if any: suppression match (address or domain); contact status ≠ verified; unfilled template tokens (`{{`, `[`, `]` patterns); banned phrases (config); a client name from `config.never_name`; more than 1 link, or a link not on the tenant's allowlist; body over 120 words; subject over 70 chars; any claim about certifications/registrations not in the approved claims list (code checks for keywords like FDA, ISO, CE, 13485, registered, certified, approved and requires a matching `tenant_claim_id`); daily mailbox cap reached; outside the recipient's office hours window (draft still created but scheduled). Every result stored in `guard_results` with reasons.

**Into Gmail.** Passing drafts are created with Gmail API `users.drafts.create` in the outreach mailbox, with a List-Unsubscribe header and the tenant's postal address and opt-out line in the signature (CAN-SPAM). The approver edits and sends from Gmail. A poll of the Sent folder marks the draft `sent` and stores the final text; the diff from our draft feeds the learning loop.

**Replies.** The worker polls Gmail history every 5 minutes. Messages in outreach threads go to `reply-triage` (Haiku): `interested | question | later | not_interested | unsubscribe | out_of_office | bounce | other`, plus extracted asks. `unsubscribe` and hard `not_interested` → `suppressions` at once and cancel pending follow-ups. `interested` / `question` → Sonnet drafts a reply suggestion as a Gmail draft in the thread, through the same guard. Bounces mark the contact invalid.

**Done when:** a good firm produces a guarded draft in Gmail; sending it from Gmail marks it sent; a test reply is triaged correctly; an unsubscribe suppresses the address and cancels follow-ups.

### 4.3 Spec intake (public page `/rfq/[tenantSlug]`)

Two doors, one form engine (schema from config):
- **Our range:** product (from config catalogue list), quantity, branding (buyer's brand / plain), packaging, sterilisation (yes/no/method), target date, target price (optional), notes.
- **Your design:** drawing/spec upload (PDF, DWG, STEP, images; 25 MB each, 5 files), material, quantity per year and first order, sterility, packaging, regulatory class if known, target price (optional), timeline, notes.
- Always: name, company, work email, country, how they heard (prefilled from outreach token).

On submit: Turnstile check → files to Storage → `intakes` row → job `intake-extract` → confirmation email to buyer via Resend with the stated response time → notification to MediTEC sales inbox. The outreach token links the intake to the firm and contact (closing the loop).

**Extraction (`intake-extractor`, Sonnet; PDFs and images passed as documents).** Normalises the request into `intake_spec` JSON: items, materials, quantities, sterility, packaging, dimensions found, missing fields, file summaries. Untrusted-input rules apply.

**Done when:** both doors submit with files from a phone and desktop; the buyer gets a confirmation; MediTEC gets a notification; `intake_spec` is filled.

### 4.4 Fit check

Agent `fit-checker` (Sonnet). Input: `intake_spec` + `config.capabilities` (processes, materials, product codes with strength, MOQs, capacity notes, cleanroom class, sterilisation methods, exclusions like implants). Output: `verdict` (`fit | partial | no_fit`), reasons tied to capability entries, missing information list, risks, an engineer brief (for fit/partial), and a draft reply to the buyer (ask for missing info, or a polite decline that suggests nothing false). Code rule: `no_fit` drafts are never auto-sent; all replies go to the approver as Gmail drafts through the guard.

MediTEC confirms the verdict in `/app/intake/[id]` (Confirm / Override with reason). Overrides become lessons.

**Done when:** three test intakes (clear fit, partial with missing material, out-of-scope implant) get the right verdicts and sensible drafts.

### 4.5 Tracker and dashboard

- Pipeline stages per firm: `candidate → researched → approved → contacted → replied → intake → fit_confirmed → quoted → sample_requested → validation → ordered | lost`. Stage changes are events (`pipeline_events`).
- `/app/dashboard`: this week vs baseline (from `baselines`): verified contacts, emails sent, reply rate, intakes, complete-intake share, hours to first answer, quotes, sample requests, AI and API spend.
- Quote and sample stages are set by MediTEC in the app (one click with optional value); AI never sets prices.
- Nightly mirror of pipeline + intakes to a Google Sheet (one tab each).
- Weekly digest (Monday 08:00 IST) via Resend to MediTEC admin and operator: 3 numbers, what needs them, link.
- Lost quotes ask for a one-tap reason.

**Done when:** a synthetic week of events renders the dashboard correctly and the Sheet mirrors it.

### 4.6 Product radar (built now, switched on by flag `radar.enabled`)

Monthly job:
1. **Patents:** PatentsView PatentSearch API (API key required, **VERIFY** endpoint and fields) for CPC groups in config (e.g., A61B, A61M, A61F subgroups) — (a) patents granted in the last 60 days; (b) patents with filing date 19–20 years ago (approaching term end, **estimate only**: term adjustments and early lapses change this).
2. **New FDA clearances:** openFDA 510(k) decisions in the last 60 days in MediTEC's product codes and adjacent codes in config.
3. Agent `radar-analyst` (Haiku) writes one opportunity card per candidate: what it is, why it may fit MediTEC's processes, which buyer types sell this category (and the count of matching firms from discovery), plus the fixed line: "Needs a freedom-to-operate review by a patent attorney before any investment."
4. Cards appear in `/app/radar`; MediTEC marks Interested / Not for us. Interested cards create a discovery segment so outreach can pre-sell.

### 4.7 Learning loop

- **Tone lessons:** weekly, `lesson-reflector` (Sonnet) compares our drafts with what was actually sent and proposes up to 5 short tone/content lessons. MediTEC approver accepts or rejects in `/app/lessons`. Only accepted lessons enter `tenant_lessons` and the writer prompt.
- **Fit lessons:** verdict overrides become proposed capability notes, accepted by MediTEC.
- **Scoring:** weekly report of reply and intake rates by tier and by signal. When `outcomes ≥ 100`, a logistic regression (in a script, not in production code) suggests new weights; operator approves a new `scoring_weights` version.

## 5. Agents and models

| Agent | Model | Reads | Writes | Volume / month (pilot) | Why this model |
|---|---|---|---|---|---|
| firm-researcher | claude-haiku-5-5 | 3 web pages per firm | claims, people, categories | ~60 firms | Extraction at volume |
| contact-parser (inside researcher) | claude-haiku-5-5 | team page text | names, titles | — | Same call |
| outreach-writer | claude-sonnet-5-5 | research, tenant claims, lessons | email draft | ~120 drafts incl. follow-ups | Writing quality matters most |
| reply-triage | claude-haiku-5-5 | inbound reply | label, asks | ~60 | Classification |
| reply-drafter | claude-sonnet-5-5 | thread, tenant facts | reply draft | ~15 | Customer-facing writing |
| intake-extractor | claude-sonnet-5-5 | form + PDFs/images | intake_spec | ~20–60 | Reads drawings and PDFs |
| fit-checker | claude-sonnet-5-5 | intake_spec, capabilities | verdict, brief, draft | ~20–60 | Judgement against a capability list |
| radar-analyst | claude-haiku-5-5 | patent/510(k) records | opportunity cards | ~50 | Summarising |
| lesson-reflector | claude-sonnet-5-5 | draft vs sent diffs, overrides | proposed lessons | 4 | Careful comparison |
| digest-writer | claude-haiku-5-5 | metrics JSON | 120-word summary | 4 | Short summary |

**Model requirements**
- Two models only: `claude-haiku-5-5` and `claude-sonnet-5-5`. Opus is not needed in production; it can be used as an offline judge in evals if wanted.
- All calls use forced tool use with a JSON schema (the agent's output schema), `temperature` 0 for extraction/classification, 0.4 for writing.
- PDF and image inputs only for `intake-extractor` (Sonnet). Max 5 files, 25 MB each; larger CAD files are stored but not sent to the model (summarised as "file attached, not read").
- No web-search tool calls in v1: code fetches pages. (Anthropic web search can be added for firms with no domain; costs per search, **VERIFY**.)
- No embeddings in v1.
- Prompt caching on the static system prompt and tenant config block for writer and fit-checker.
- Budget guard: per-tenant monthly cap in config (default USD 50); jobs pause and alert when 80% is reached.
- Expected spend at pilot volumes is in line with the proposal's estimate of roughly USD 15–30 a month for AI, plus hosting. **VERIFY** against current Anthropic pricing.

## 6. Connectors (`lib/connectors/*`)

| Connector | Calls | Notes |
|---|---|---|
| `openfda` | registrationlisting, udi, 510k, classification | API key; paginate with `limit`/`skip`; retry 429 with backoff; store raw |
| `patentsview` | PatentSearch API | API key; **VERIFY** endpoint, query syntax, field names |
| `web` | GET up to 3 pages per domain | robots.txt respected; UA "NexaIQResearchBot (+contact URL)"; 10 s timeout; HTML → text with readability |
| `hunter` | domain-search, email-finder | optional; off by default |
| `verifier` | Reoon or ZeroBounce single verify | maps provider statuses to verified/risky/guess/invalid |
| `gmail` | OAuth; drafts.create, threads.get, history.list, messages.get | Scopes `gmail.compose`, `gmail.readonly`. Create the OAuth client inside MediTEC's own Google Workspace Cloud project as an **Internal** app to avoid Google's restricted-scope verification (**VERIFY**). Tokens encrypted. |
| `sheets` | values.batchUpdate | Service account with access to one sheet |
| `resend` | emails.send | Only transactional mail from a verified tenant domain |
| `storage` | Supabase Storage | private bucket, signed URLs 10 min |
| `turnstile` | siteverify | on intake submit |

Every connector: typed request/response, timeouts, retries with jitter, and a fixture mode for tests (`CONNECTOR_MODE=fixture` reads from `tests/fixtures/<connector>/`).

## 7. Worker, jobs and schedule (Railway)

**Repo layout.** One repo, one package: `app/` (Next.js, deployed to Vercel), `worker/` (Node entry, deployed to Railway), shared `lib/` (agents, connectors, db, guard, scoring). Code in `lib/` must not import anything from `next/*`.

**Worker process (`worker/index.ts`):**
- Starts a tiny HTTP server on `$PORT` with `GET /health` (returns 200 if the DB is reachable and the loop ran in the last 2 minutes) for Railway's health check.
- **Scheduler:** `croner` with timezone `Asia/Kolkata`, each schedule only *enqueues* a job with an idempotency key like `discovery:2026-W50`, so a restart or double fire never duplicates work.
- **Job loop:** every 10 s, claim up to 5 jobs with `UPDATE jobs SET status='running' ... WHERE id IN (SELECT id FROM jobs WHERE status='queued' AND run_after <= now() ORDER BY run_after FOR UPDATE SKIP LOCKED LIMIT 5) RETURNING *`. Run with concurrency 3. On error: `attempts+1`, back off `run_after = now() + 2^attempts minutes`, `failed` after `max_attempts`. Jobs stuck `running` over 30 min are reset to `queued` (crash recovery).
- **Shutdown:** on SIGTERM stop claiming, let running jobs finish up to 25 s, re-queue the rest.
- Respects `tenants.outreach_paused` (kill switch) and the budget guard before any outreach or AI job.

**Schedule (IST, enqueue only):**

| When | Job |
|---|---|
| Tue 02:00 weekly | `discovery`: fda-ingest → resolve → score → research (Tier A) → contacts, as chained jobs |
| Every 5 min | `gmail-poll`: replies and sent detection |
| Every hour at :07 | `followups`: due follow-up drafts within recipients' office hours |
| Daily 00:00 | `sheet-mirror` |
| Mon 08:00 weekly | `digest` |
| Mon 02:00 weekly | `lessons` (lesson-reflector) |
| 2nd of month 02:00 | `radar` (only if enabled) |

**Event jobs from the web app:** new intake → `intake-extract` → `fit-check`; review marked Good → `outreach-draft` step 1; settings saved → `config-reseed` (capability codes, exclusions).

**Railway setup:** one service from this repo, root directory `/`, start command `pnpm worker:start` (runs the built worker), health check path `/health`, restart on failure, 1 replica (the loop is safe with more, but one is enough). Environment variables as in `.env.example` (worker section). Watch paths `worker/**`, `lib/**`, `supabase/**` so web-only changes don't redeploy it (**VERIFY** current Railway config keys).

## 8. Screens

Operator and client share one app with role-based views (`/app`):

| Route | Who | Purpose |
|---|---|---|
| `/app` | all | Dashboard: this week vs baseline, what needs you |
| `/app/firms` | operator, client | Ranked firms, filters by tier/stage, search |
| `/app/firms/[id]` | operator, client | Score, reasons, claims with links, contacts, timeline |
| `/app/review` | operator | Weekly Tier A review (Good / Wrong fit / Bad data), spot-checks |
| `/app/outreach` | operator, approver | Drafts status: guarded, in Gmail, sent, replied; guard failures with reasons |
| `/app/intake` + `[id]` | client | Intakes, extracted spec, fit verdict, confirm/override, engineer brief, files |
| `/app/pipeline` | client | Kanban by stage; set quoted/sample/order/lost (+ lost reason) |
| `/app/radar` | client | Opportunity cards, Interested / Not for us |
| `/app/lessons` | approver, admin | Proposed lessons to accept/reject |
| `/app/settings` | admin, operator | Tenant config editor (capabilities, claims, exclusions, sending rules), mailbox connection, kill switch |
| `/rfq/[tenant]` | public | Two-door intake |
| `/u/[token]` | public | One-click unsubscribe |

**Kill switch:** `settings` has "Pause all outreach" (stops drafting and follow-ups instantly; logged).

## 9. Build order (today)

| Phase | Build | Done when |
|---|---|---|
| 0 | Repo with `app/`, `worker/`, `lib/`; Next.js + Tailwind/shadcn on Vercel; worker on Railway with `/health`, scheduler and job loop; Supabase project, migration, seed tenant from config; auth + roles; `ai_calls` logging; crypto helper; CI scripts | Login works on the Vercel URL; seed visible; a dummy job enqueued from the app is run by the Railway worker; Railway health check green |
| 1 | openFDA connector + ingest + raw tables (+ fixtures) | Raw rows for MediTEC codes; field names confirmed and noted in `docs/fda-fields.md` |
| 2 | Firm resolution, signals view, exclusions, scoring, reasons | Ranked list in `/app/firms`; merge review list exists |
| 3 | Web fetch + firm-researcher + quote verification + contacts + verifier + `/app/review` | Tier A researched with valid quotes; verified contacts |
| 4 | Gmail OAuth + outreach-writer + guard + drafts + sent detection + follow-ups + triage + suppressions + unsubscribe page | Full outreach loop on a test mailbox |
| 5 | Intake page (two doors, uploads, Turnstile) + Resend notifications + intake-extractor | Phone and desktop submissions produce specs |
| 6 | fit-checker + `/app/intake/[id]` + replies as Gmail drafts | 3 test intakes verdicted correctly |
| 7 | Pipeline, dashboard, baselines, Sheet mirror, digest, lost reasons | Synthetic week renders; Sheet mirrors |
| 8 | Radar (flagged), lessons, settings editor, kill switch, budget guard | Radar produces cards on fixtures; a lesson flows from diff to prompt |

## 10. Test plan (to write after the build)

- **Unit (Vitest):** signals and scoring math; reasons text; firm resolution matching; guard rules (one test per rule); pipeline stage transitions; budget guard; office-hours scheduling.
- **Connector contract tests** against fixtures; one live smoke test per connector behind `LIVE=1`.
- **Agent evals** (`evals/`): golden sets — 20 firm pages with expected claims; 30 replies with expected labels; 10 intakes with expected verdicts; 10 drafts scored on rules (length, one fact, one ask, no banned phrases). Run with recorded responses in CI, live on demand. Gate: triage ≥ 90% label accuracy; fit verdict 9/10; researcher quote-valid rate 100% after verification.
- **E2E (Playwright):** intake both doors → spec → verdict → draft reply; outreach: good firm → guarded draft → simulated send → simulated reply → triage → pipeline stage; unsubscribe link → suppression → no further drafts; kill switch stops drafting.
- **Worker:** scheduler enqueues once per idempotency key across restarts; stuck-job recovery; SIGTERM re-queues unfinished jobs; kill switch and budget guard stop outreach/AI jobs.
- **Security:** RLS tests (a client user cannot read another tenant), worker health endpoint exposes no data, upload type/size limits, prompt-injection fixtures (a web page and an email that try to give instructions) must not change behaviour.

## 11. Ops, safety and compliance

- **Sending domain:** separate domain owned by MediTEC, SPF/DKIM/DMARC set, warmed for 2–3 weeks before the first real send; daily cap starts at 10 per mailbox and ramps (config). Warmup itself uses an outside service; not built here.
- **CAN-SPAM:** truthful sender and subject, postal address, working opt-out honoured within 10 business days (we do it instantly). US recipients only in v1; EU/UK contacts excluded until GDPR position is reviewed. Not legal advice.
- **Claims:** only approved tenant claims, each tied to a document in config. Client names never mentioned without written permission (`config.never_name`).
- **Patents:** radar is a shortlist, never a clearance opinion; every card carries the freedom-to-operate line.
- **Data:** business contact data only; no patient data; intake files private; deletion on request (`/app/settings` → export and delete tenant data).
- **Monitoring:** worker health (Railway alerts on failed health checks), failed jobs, guard block rate, bounce rate (> 3% pauses sending), spend vs cap, Gmail token expiry. Alerts to operator by email.

## 12. Inputs needed from MediTEC (discovery)

Capability list with strengths per product code, processes, materials, MOQs, capacity; product range list for the "our range" door; current customers and US agent network (exclusions); approved claims with documents (registrations, ISO 13485, CE); never-name list; positioning line; proof assets (capability PDF, certificates, photos); sample policy; sending domain and mailbox; approver name; postal address for emails; baseline numbers; Google Sheet for the mirror.

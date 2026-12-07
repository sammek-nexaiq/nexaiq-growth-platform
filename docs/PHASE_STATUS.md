# Phase status

Each phase's "done when" (BUILD_PACK §9) and the evidence. **Live** = against real services; **fixture** = recorded or synthetic inputs because a credential or account is still missing.

## Phase 0: done (live), 2026-12-07

Login on https://nexaiq-growth.vercel.app, seed visible, dummy jobs #2 and #3 run by the Railway worker, Railway health green. Details in the phase 0 commit messages.

## Phase 1: openFDA connector and ingest: done (live, local DB), 2026-12-07

- `lib/connectors/openfda.ts` (paging, skip-cap split, 404 = no matches, retries, fixture mode), `lib/discovery/ingest.ts`, job `fda-ingest`.
- MediTEC's 18 product codes taken from its own FDA listing (owner/operator 9096299) into `config/meditec.tenant.json`.
- Live run: registrationlisting 2 627, UDI 23 436, 510(k) 348, classification 18, owner pass 133 957 listings for 1 181 owners. About 4 minutes.
- Field names confirmed: `docs/fda-fields.md`.

## Phase 2: resolution, signals, exclusions, scoring: done (live data, local DB), 2026-12-07

- `lib/discovery/resolve.ts` (owner number → FEI → trigram ≥ 0.85 auto-merge; 0.6–0.85 to review), `lib/discovery/score.ts`, jobs `resolve-firms`, `score-firms`. Screens `/app/firms`, `/app/firms/[id]`, `/app/firms/merges`.
- Live data: 1 181 owners → 1 165 firms (16 auto-merges, all true duplicates), 115 pairs in merge review, 1 299 brands.
- Scoring run 1: 378 candidates after exclusions (777 outside the US, 6 inactive, 3 customers, MediTEC itself). Tier A 50 (60.4–85.0), B 100, C 228.
- Tests: `tests/discovery.test.ts` (signals math, tiers, reasons, normalisation), `tests/discovery.db.test.ts` (ingest → resolve → score on synthetic records, idempotent re-run).

## Phase 3: web fetch, firm-researcher, quote checks, contacts, verifier, review: built; live check partial, 2026-12-07

- `lib/connectors/web.ts` (robots.txt, named UA with `/bot` contact page, 10 s timeout, HTML → text, private-address and redirect checks), `lib/ai/prompts/firm-researcher.ts` (`firm-researcher@1`), `lib/research/*` (page choice, quote and people checks, role buckets, email pattern, contacts), `lib/connectors/verifier.ts` (Reoon or ZeroBounce), `lib/connectors/hunter.ts` (optional), jobs `research-firms` and `research-firm`, `/app/review` (Good / Wrong fit / Bad data, 10 weekly claim spot-checks), operator domain setter on `/app/firms/[id]`.
- **Live:** fetcher read 15 of 19 Tier A sites that have a domain (Medline blocked by its robots.txt, as it should be; 3 network failures or junk domains).
- **Fixture only:** the model call and the verifier. No `ANTHROPIC_API_KEY` or verifier key is set. `tests/research.db.test.ts` runs the whole flow on a fixture site that includes a prompt-injection attempt: 3 claims kept, the injected "ISO 13485" claim dropped, an invented person rejected, 1 verified and 1 risky contact.
- **Gap:** only 19 of 50 Tier A firms have a website domain in FDA data (UDI support emails). The operator can set the rest on the firm page, which queues research. The "≥ 1 verified contact for 70 % of Tier A" target cannot be measured until the API and verifier keys exist.

## Phase 4: outreach writer, guard, Gmail drafts, sent detection, follow-ups, replies: built (fixture), 2026-12-07

- `lib/guard` (pure code, 14 rules: suppression, contact verified, template tokens, banned phrases, never_name, ≤ 1 link, link allowlist, ≤ 120 words, ≤ 70-char subject, empty, unapproved claim id, regulatory keyword without a cited approved claim, step-1 research fact, daily cap) and recipient office hours. One test per rule: `tests/guard.test.ts`.
- `lib/connectors/gmail.ts` (REST: drafts create/get/delete, threads, messages, history; **no send function**, enforced by a test that scans lib/app/worker), `gmail-oauth.ts`, `gmail-fake.ts` (scriptable Gmail for fixture mode and tests). Refresh tokens AES-256-GCM encrypted; OAuth `state` HMAC-signed with a nonce cookie.
- Prompts `outreach-writer@1`, `reply-triage@1`, `reply-drafter@1`. Jobs `outreach-start`, `outreach-draft`, `followups`, `gmail-poll`, `reply-triage`, `reply-draft`, `gmail-drop-drafts`. Screens `/app/outreach` (mailbox connect, counts, drafts with guard reasons, replies with labels and "needs your answer"), public `/u/[token]` (POST-only suppression) and `/u/[token]/one-click` (RFC 8058). Role-based nav.
- **Done-when, on fixtures** (`tests/outreach.db.test.ts`, 7 tests, scripted Gmail): a Good firm gets a guarded step-1 draft with List-Unsubscribe, postal address and opt-out line, created once (re-run makes no second model call or draft); sending it from "Gmail" marks it sent with the edited text and dates follow-ups at +4 / +10 days; step 2 lands in the same thread; an "interested" reply is triaged, cancels follow-ups and gets a suggested reply draft; "please remove me" is suppressed by code (address + domain) and cancels follow-ups; the `/u/` link suppresses and the draft is deleted from Gmail; a draft naming a customer is blocked; a bounce marks the contact invalid; the kill switch cancels drafting but not polling.
- **Not live yet:** needs a Gmail mailbox and OAuth client (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`), `ENCRYPTION_KEY` on Vercel and Railway, `ANTHROPIC_API_KEY`, and MediTEC's real sender name, title, postal address and approved claims.

## Phase 5: intake page (two doors, uploads, Turnstile), notifications, intake-extractor: built (fixture model, local browser), 2026-12-07

- Public `/rfq/[tenant]`: two doors from one form engine (`lib/intake/form.ts`, zod on both sides), outreach token `?t=` links the intake to firm and sequence (pipeline `intake`), Turnstile, honeypot, rate limit, files up to 5 × 25 MB in 3 MB chunks to private storage (`lib/storage`, Postgres). Jobs `intake-extract` (`intake-extractor@1`, PDFs as document blocks, images as image blocks, CAD listed as not read) → `fit-check`, and `intake-notify` (buyer confirmation with the response time, sales notification), each email sent once.
- **Browser check (local dev server, fixture mode):** desktop design-door submission with a PDF and a 4 MB STEP file (2 chunks) → intake `received`, 4 194 394 bytes stored, `intake-extract` and `intake-notify` queued; mobile (375 × 812) range-door submission with a photo → thank-you shown. Turnstile ran with the test widget.
- **Tests** (`tests/intake.db.test.ts`, 4): bad form / failed Turnstile / honeypot / bad file type / oversize refused; range door → spec filled, emails to buyer and sales once; design door → chunk gap refused, retried chunk ignored, bytes intact, PDF sent to the model, STEP "attached, not read"; token links the firm; 6th request from one network in an hour refused.
- **Not live yet:** model call (no `ANTHROPIC_API_KEY`), real Turnstile keys, a verified Resend domain for buyer mail, MediTEC's sales inbox and product catalogue.

## Phase 6: fit-checker, /app/intake and [id], replies as Gmail drafts: built (fixture), 2026-12-07

- `fit-checker@1` (capabilities from config in a cached block; spec as untrusted data). Code checks: reasons citing unknown capabilities are flagged; no_fit gets no engineer brief. `/app/intake` list, `/app/intake/[id]` (form, private file downloads, spec, verdict, brief, draft reply, Confirm / Override with reason → proposed capability lesson, pipeline `fit_confirmed`). Confirm queues `intake-reply`: a guarded Gmail draft to the buyer (no unsubscribe header on answers to their own request). Overrides get no automatic draft.
- **Tests** (`tests/fit.db.test.ts`, 4): speculum → fit, ring pessary missing silicone grade → partial, hip stem implant → no_fit; confirmed verdicts become Gmail drafts, overrides don't; a reply claiming "FDA approved" is blocked by the guard.
- **Browser check (local, fixture):** `/app/intake` lists a fit and a partial verdict; the detail page shows spec, verdict, brief and draft reply; an override created the proposed lesson; a file download returns an attachment. **Not live:** the model.

## Phase 7: pipeline, dashboard, baselines, Sheet mirror, digest, lost reasons: built (fixture), 2026-12-07

- `lib/metrics/week.ts` (weeks Monday 00:00 IST; verified contacts, emails sent, reply rate excluding bounces and out-of-office, intakes, complete-intake share, hours to first answer, quotes, sample requests, AI spend; baselines; "needs you" counts with links). Dashboard `/app` shows this week / last week / baseline and Needs you.
- `/app/pipeline`: kanban from the latest event per firm (candidate and researched shown as counts). Approvers move a firm to quoted / sample / validation / ordered / lost; lost needs a reason; values are what the person types. Every move is audited.
- `sheet-mirror` (`lib/connectors/sheets.ts`, service-account JWT signed with node crypto, plain REST; Pipeline and Intakes tabs replaced nightly). Skipped while `config.sheet.spreadsheet_id` is a placeholder. Fixture mode writes `.outbox/sheets/<id>.json`.
- `digest` (`digest-writer@1`, Haiku): last full week vs the week before and baseline, to the tenant's client admins and `OPERATOR_EMAIL` via Resend, once per week. Code rejects model text containing any number not in the input and falls back to code-written text; without a model key, code writes it.
- **Tests:** `tests/week.db.test.ts` (5): week boundaries in IST; lost without a reason / system stages refused; synthetic week gives verified 2, sent 4, reply rate 25 %, intakes 2, quotes 1, samples 1, spend $0.42; Sheet fixture has both tabs with the lost reason and quote value; digest sent once to admin + operator, an invented "300 %" falls back to code text, the fixture model text is used. `tests/sheets.test.ts` (2): RS256 assertion verifies with the public key; key read as JSON or base64.
- **Browser check (local):** `/app` shows the week table (2 intakes, 50 % complete, 3.1 h to first answer, $0.14 AI spend) and Needs you (50 Tier A to review, 115 merges, …). `/app/pipeline`: Lost without a reason shows "Not moved: a lost reason is required."; Quoted with 15 000 moves the card and shows USD 15,000.
- **Not live yet:** Sheet id and a service account with edit access to it (`GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON`); a verified Resend domain; baselines from MediTEC (none recorded yet, so the Baseline column shows —).
- `pnpm typecheck && pnpm lint && pnpm test` pass: 20 files, 110 tests (DB tests against the local Postgres).

## Phase 8: radar (flagged), lessons, settings editor, kill switch, budget guard: built (fixture), 2026-12-07

- Migration `0007_learning_radar.sql` (radar card status columns, lesson week, one proposal per lesson text).
- **Radar** (`lib/radar/*`, `radar-analyst@1`, job `radar`, only when `radar.enabled`): new 510(k) clearances in the tenant's and adjacent product codes (openFDA, last 60 days) and patents in the configured CPC groups. Records reach the model as untrusted data; code fixes the freedom-to-operate line (the schema rejects any other text) and drops processes the tenant does not have; each card counts the firms that list the product code and links to `/app/firms?code=…` (the "segment"). `/app/radar`: Interested / Not for us (approver+, audited).
- **Patents are fixture-only.** `patentsview.org` now redirects to the USPTO Open Data Portal transition guide, the old `search.patentsview.org` host does not resolve, and the guide needs a USPTO.gov sign-in. Live runs report "patent source not configured" and still run the 510(k) part.
- **Lessons** (`lesson-reflector@1`, job `lessons`, weekly): pairs of {our draft, what was sent} from last week plus fit overrides; needs at least 2. Code drops lessons that mention prices, numbers, certifications, approvals or "we can make…", and any claiming more evidence than there were edits. `/app/lessons`: Accept / Reject (approver+, audited). Accepted tone/content lessons go into the writer's cached tenant block (`acceptedLessons`, used by `lib/outreach/draft.ts`).
- **Settings** `/app/settings` (client admin, operator): kill switch (Pause all outreach / Resume, audited), AI spend vs cap, mailbox state, whole-config JSON editor (must parse, pass the config schema and keep the slug; changed sections audited; queues `config-reseed`, which reloads capability codes).
- **Budget guard:** at 80 % of the monthly cap the runner emails client admins and the operator once a month (`budget.alert` in the audit log); at 100 % AI jobs wait (unchanged from phase 0).
- **Tests:** `tests/learning.db.test.ts` (5): fixture radar finds 4 (drops wrong code and wrong CPC), writes 2 cards with the fixed caution and only our processes, counts 2 matching firms; the card written from an injected record ("free to make" in the text) is refused by code, and a card with any other caution text is refused by the schema; re-run makes no new calls; disabled radar skips; unavailable source is reported, not fatal. Lessons: one edit → skip; two edits + one override → 1 proposal (FDA lesson, over-evidenced lesson and reflector capability lesson dropped); a second run the same week makes no model call; accepted → appears under "Tone lessons" in the writer context. Budget: below → alert at 85 % → already alerted, one email. Reseed follows config. `tests/settings.test.ts` (8): config editor checks; lesson filter.
- **Browser check (local, fixture radar run):** `/app/radar` shows 3 cards and 1 "failed the platform's checks"; Interested marks and re-sorts. `/app/lessons`: Accept moves the lesson to Decided. `/app/settings`: Pause → "Resume outreach" → Active; a slug change is refused with a message; a cap change saves ("Saved: budget."), is audited and queues `config-reseed` (cap reverted afterwards). The nav now wraps on narrow screens.
- **Live check:** the openFDA 510(k) query the radar uses (`decision_date:[… TO …] AND product_code:(…)`) returns results (1 681 clearances since June 2026; the code filter works).
- **Not live yet:** radar model calls (`ANTHROPIC_API_KEY`), a patent source (USPTO ODP account and endpoint), the lessons job needs real sent emails.
- **Not built:** tenant data export and deletion (BUILD_PACK §10); a stored discovery segment (Interested links to the filtered firms list); `config-reseed` reloads capability codes only (exclusions are read from config at scoring time).
- **After review:** lessons job marked once per week (no second model call); reflector capability lessons dropped (overrides already create them); radar cards stating a design is "free to make / expired / unprotected" refused by code; digest records each recipient so a retry never re-sends.
- `pnpm typecheck && pnpm lint && pnpm test` pass: 22 files, 123 tests; `pnpm build` compiles.

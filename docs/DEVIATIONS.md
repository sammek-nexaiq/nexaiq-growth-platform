# Where this repo differs from the build pack

`docs/BUILD_PACK.md` is the spec. These are the deliberate differences, with the reason for each. Read this file after the build pack.

## 1. Railway Postgres instead of Supabase (decided 2026-12-07, phase 0)

The Supabase org was at its limit of free projects, so the owner chose Railway Postgres. What replaces each Supabase service:

| Supabase piece | Replacement here |
|---|---|
| Postgres | Railway Postgres 18 (`postgres-ssl:18` template). Worker uses the private URL; Vercel uses the public URL with `?sslmode=require`. |
| Auth (magic link, `auth.users`, `auth.uid()`) | `db/migrations/0000_auth_shim.sql` adds `auth.users`, `auth.uid()` (reads the transaction-local `app.user_id`), `auth.login_tokens` and `auth.sessions`. `lib/auth/magic-link.ts` issues single-use, 15-minute tokens (SHA-256 stored) and 30-day DB sessions. Links are emailed with Resend. The token is consumed on POST (the "Continue" button), so mail scanners that prefetch the link can't burn it. |
| RLS | Policies from `0001_init.sql` are unchanged. The connecting role owns the tables and bypasses RLS, so every read made for a signed-in user runs through `withUser()` in `lib/db.ts`: one transaction with `set local role app_user` and the user id set transaction-locally. `app_user` gets SELECT table by table (`0002_app_user_grants.sql`). Views are not granted, because they would bypass RLS. Neither are `mailboxes.oauth_token_enc` or the `auth` tables. Writes go through server code after a role check, as the build pack already planned. |
| Storage (`intake-files` bucket) | Not needed until phase 5. Planned: a Railway bucket (S3-compatible) with short-lived presigned URLs. Decide then. |
| Migrations | `db/migrations/*.sql`, applied by `scripts/migrate.mjs` (advisory lock, `schema_migrations` table). Runs as Railway's `preDeployCommand`. `0001_init.sql` is the build-pack schema, byte for byte. |
| Supabase connection pooler | None. Keep `DB_POOL_MAX` small on Vercel (1–2). |

## 2. Structured output instead of forced tool use (phase 0)

`prompts/_conventions.md` asks for forced tool use (`tool_choice: {type: "tool", name: "submit"}`). `claude-sonnet-5-5` rejects forced `tool_choice` with a 400. `lib/ai/call.ts` uses structured outputs instead: `output_config.format` takes a JSON schema generated from the agent's zod schema. The output is still validated with zod. One retry with the validation error is allowed; after that the call is logged as `invalid_output`. The guarantees are the same: schema-valid JSON and no free-text parsing.

## 3. No `temperature` (phase 0)

The build pack sets `temperature` to 0 for extraction and 0.4 for writing. Current models (Haiku 5.5, Sonnet 5.5) reject non-default sampling values. Use `output_config.effort` (`low` / `medium` / `high`) per agent instead, and tune it with the evals.

## 4. Smaller items

- `cacheComponents` is off in `next.config.ts`: every `/app` screen is per-user, and classic dynamic rendering is simpler.
- The scheduler only enqueues job types that already have a handler. Later phases switch their schedules on by registering handlers in `lib/jobs/handlers.ts`.
- Idempotency keys include the tenant slug, because the `jobs` unique key is `(type, idempotency_key)` with no tenant.
- `lib/ai/pricing.ts` has the cost rates. **VERIFY** them against Anthropic pricing before trusting spend numbers.

## 5. Outreach (phase 4)

- **Approved claims** are only those with `"status": "approved"` in `approved_claims`. All MediTEC claims are `to_confirm` today, so every draft that mentions FDA/ISO/CE is blocked by the guard until a person approves the claim's document. This is deliberate.
- **The guard checks the text the model wrote** (subject and body). The signature, postal address and unsubscribe line are added by code afterwards and do not count towards the one-link or 120-word limits.
- **Link allowlist:** the build pack names "the tenant's allowlist" but the config has none. It is derived: the app's own host (intake link) plus proof-asset hosts, plus an optional `sending.link_allowlist`.
- **Daily cap and office hours defer, they don't block.** Cap reached → the message is re-dated to tomorrow. Outside the recipient's hours → the draft is still created, with `send_after` shown on `/app/outreach`.
- **Drafting stops until the sending config is real.** `sending.sender_name`, `sender_title`, `postal_address`, `positioning` and `ask` must not be `TO_…` placeholders, or drafting jobs are skipped with the missing keys named (CAN-SPAM needs a real address).
- **Opt-outs never wait.** `gmail-poll`, `reply-triage` and `gmail-drop-drafts` are not stopped by the kill switch. Plain opt-out wording ("unsubscribe", "remove me", "stop emailing", …) is suppressed by code during the poll, before and independent of the triage model. An opt-out suppresses the address and its company domain (not free-mail domains), cancels unsent messages and deletes their Gmail drafts.
- **Any human reply stops automatic follow-ups** (not only unsubscribe / not interested). An out-of-office puts the sequence back.
- **One sequence per firm**, to the best verified contact (sourcing first). `outreach_sequences` is unique on `(tenant_id, contact_id)`.
- **Gmail OAuth client:** `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` env vars (an Internal app in the tenant's Workspace). The redirect URI is `<APP_URL>/app/outreach/callback`. No `googleapis` package: plain REST.

## 6. Intake (phase 5)

- **File storage is Postgres for now** (`intake_blobs`, bytea), not a bucket. Vercel functions accept at most 4.5 MB per request, so the browser sends files in 3 MB chunks (`/rfq/[tenant]/api/upload`, offset-checked, retry-safe). Files are private and served only through a role-checked route. No new paid service was added; a Railway bucket (S3-compatible, presigned uploads) can replace `lib/storage` later if volume grows. 5 × 25 MB per intake fits comfortably at pilot volumes.
- **Submission is three requests** (start → chunks → finish) instead of one form post, for the same reason. The upload secret is returned once and stored hashed.
- **Turnstile without keys uses Cloudflare's documented always-pass test keys** (`1x00000000000000000000AA`). Set `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` before the form is public. There is also a honeypot field and a limit of 5 intakes per network per hour.
- **Emails go out from the worker** (`intake-notify`), not from the request, so a slow Resend call never blocks the buyer. With Resend's `onboarding@resend.dev` sender, mail only reaches the Resend account owner; buyer confirmations need a verified sending domain.
- **Sales inbox** comes from `config.intake.notify`; while that is a placeholder, `OPERATOR_EMAIL` gets the notification.
- **CAD and other non-PDF/image files** are stored but not sent to the model; the spec lists them as "file attached, not read". Images over 5 MB (API limit) and files beyond 20 MB per intake are treated the same way.

## 7. Pipeline and reporting (phase 7)

- **No `googleapis` package for Sheets.** The service-account JWT is signed with `node:crypto` and the Sheets REST API is called directly (same approach as Gmail). The key may be raw JSON or base64 in `GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON`.
- **The mirror replaces whole tabs** (clear + write) rather than upserting rows: the Sheet is a read-only copy; edits there are overwritten.
- **Digest numbers are guarded in code.** If the model's text contains any number not present in its input, the code-written digest is sent instead. The digest is still sent when there is no model key or the AI budget is used up.
- **Digest recipients** are the tenant's `client_admin` members plus `OPERATOR_EMAIL`; sent at most once per week (recorded in `audit_log` as `digest.sent`).
- **Stage moves from the board are limited to manual stages** (quoted, sample requested, validation, ordered, lost). Earlier stages are only set by the system.

## 8. Radar, lessons, settings (phase 8)

- **No PatentsView client.** PatentsView has moved to the USPTO Open Data Portal (patentsview.org redirects to its transition guide; the old API host no longer resolves; ODP needs a USPTO.gov account with MFA and an activated API key). The patent source works on fixtures only and reports itself unavailable in live mode until the ODP endpoint and fields are confirmed.
- **"Discovery segment" for an Interested card** is the firms list filtered by the card's product code (`/app/firms?code=XXX`), not a new table.
- **A radar card the checks reject is not retried automatically** (`card_error` is kept); clearing the column lets the next run try again.
- **Lessons are filtered in code** for prices, numbers, certifications, approvals and capability statements, on top of the prompt's rule. Capability lessons are notes for whoever edits Settings; they do not change the fit checker automatically.
- **Settings edits the whole config as JSON** (validated) rather than a form per section. Data export and tenant deletion are not built yet.
- **Budget alert** runs inside the job runner before any AI job, once per tenant per month.
- **Budget guard: alert at 80 %, pause at 100 %.** BUILD_PACK §5 can be read as "pause and alert at 80 %". Here AI jobs keep running between 80 % and 100 % after the alert email, so a busy week does not stop research before anyone has seen the warning. Lower `budget.monthly_ai_usd_cap` to pause earlier.
- **Test DB = dev DB locally.** `tests/queue.db.test.ts` claims any queued job, so running the DB tests against the dev database can leave the dev tenant's queued jobs `running` until stuck-job recovery. Use a separate test database when the local worker matters.

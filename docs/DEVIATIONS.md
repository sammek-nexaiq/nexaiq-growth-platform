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

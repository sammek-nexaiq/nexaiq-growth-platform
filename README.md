# NexaIQ Growth Platform

Multi-tenant growth platform (tenant 1: MediTEC Devices). Spec: [`docs/BUILD_PACK.md`](docs/BUILD_PACK.md). Differences from the spec: [`docs/DEVIATIONS.md`](docs/DEVIATIONS.md). Rules for coding agents: [`CLAUDE.md`](CLAUDE.md).

| Part | Where it runs | Entry |
|---|---|---|
| Web app (Next.js) | Vercel | `app/` |
| Worker (scheduler + job loop) | Railway | `worker/index.ts` → `dist/worker/index.js` |
| Database | Railway Postgres | `db/migrations/` |
| Shared code | both | `lib/` (never imports `next/*`) |

## Local development

```bash
docker run -d --name nexaiq-growth-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=railway -p 56432:5432 postgres:18
cp .env.example .env.local   # set DATABASE_URL, TEST_DATABASE_URL, CONNECTOR_MODE=fixture, OPERATOR_EMAIL
pnpm install
pnpm db:migrate && pnpm db:seed
pnpm dev                     # web on :3000
pnpm worker:dev              # worker; /health on $PORT
```

With `CONNECTOR_MODE=fixture`, sign-in emails go to `.outbox/emails.jsonl`.

Checks before a phase is done: `pnpm typecheck && pnpm lint && pnpm test` (DB tests run when `TEST_DATABASE_URL` is set).

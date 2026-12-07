// Applies db/migrations/*.sql in name order, once each, under an advisory lock.
// Plain JS so it runs in the deployed image (Railway preDeployCommand).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
const dir = new URL("../db/migrations/", import.meta.url).pathname;
const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
const LOCK = 727_001; // arbitrary, constant

try {
  await sql`select pg_advisory_lock(${LOCK})`;
  await sql`create table if not exists public.schema_migrations (name text primary key, applied_at timestamptz not null default now())`;
  const done = new Set((await sql`select name from public.schema_migrations`).map((r) => r.name));
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  let applied = 0;
  for (const f of files) {
    if (done.has(f)) continue;
    const text = readFileSync(join(dir, f), "utf8");
    await sql.begin(async (tx) => {
      await tx.unsafe(text);
      await tx`insert into public.schema_migrations (name) values (${f})`;
    });
    console.log(`applied ${f}`);
    applied++;
  }
  console.log(applied ? `${applied} migration(s) applied` : "database is up to date");
} catch (e) {
  console.error(`migration failed: ${e.message}`);
  process.exitCode = 1;
} finally {
  await sql`select pg_advisory_unlock(${LOCK})`.catch(() => {});
  await sql.end({ timeout: 5 });
}

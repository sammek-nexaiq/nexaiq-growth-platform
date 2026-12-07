/**
 * Run one job type now, in this process, for a tenant (dev and ops tool).
 *   pnpm job <type> [tenant-slug] [json-payload]
 * The job is recorded in `jobs` like any other, then run through the same runner.
 */
import { closeDb, sql } from "@/lib/db";
import { handlers } from "@/lib/jobs/handlers";
import { enqueue, type Job } from "@/lib/jobs/queue";
import { runJob } from "@/lib/jobs/runner";

const [type, slug = "meditec", payloadJson = "{}"] = process.argv.slice(2);
if (!type) throw new Error("usage: pnpm job <type> [tenant-slug] [json-payload]");

try {
  const db = sql();
  const [t] = await db<{ id: string }[]>`select id from tenants where slug = ${slug}`;
  if (!t) throw new Error(`no tenant ${slug}`);
  const id = await enqueue(db, { type, tenantId: t.id, payload: JSON.parse(payloadJson), idempotencyKey: `manual:${type}:${slug}:${Date.now()}` });
  const [job] = await db<Job[]>`update jobs set status = 'running', updated_at = now() where id = ${id!} returning *`;
  const started = Date.now();
  const outcome = await runJob(db, job, handlers, new AbortController().signal);
  const [after] = await db<Job[]>`select * from jobs where id = ${id!}`;
  console.log(JSON.stringify({ job: id, type, outcome, seconds: (Date.now() - started) / 1000, last_error: after.last_error }));
} finally {
  await closeDb();
}

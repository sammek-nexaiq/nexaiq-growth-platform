import "server-only";
import type postgres from "postgres";
import { withinBudget } from "../ai";
import { checkBudgetAlert } from "../ai/budget-alert";
import { audit } from "../audit";
import type { JobHandler } from "./handlers";
import { complete, fail, type Job } from "./queue";

export type RunOutcome = "done" | "retry" | "failed" | "cancelled" | "deferred" | "skipped";

/**
 * Thrown by a handler that cannot run yet for a reason retrying won't fix
 * (a missing API key, no mailbox connected). The job is cancelled with the
 * reason instead of failing five times.
 */
export class JobSkipped extends Error {}

/**
 * Run one claimed job: apply the kill switch and budget guard, then the handler,
 * then record the result. Never throws.
 */
export async function runJob(
  sql: postgres.Sql,
  job: Job,
  registry: Record<string, JobHandler>,
  signal: AbortSignal,
): Promise<RunOutcome> {
  const handler = registry[job.type];
  try {
    if (!handler) {
      await sql`update jobs set status = 'failed', last_error = ${`no handler for type ${job.type}`}, updated_at = now() where id = ${job.id}`;
      return "failed";
    }

    if (handler.outreach && job.tenant_id) {
      const [t] = await sql<{ outreach_paused: boolean }[]>`select outreach_paused from tenants where id = ${job.tenant_id}`;
      if (t?.outreach_paused) {
        await sql`update jobs set status = 'cancelled', last_error = 'outreach paused (kill switch)', updated_at = now() where id = ${job.id}`;
        await audit(sql, { tenantId: job.tenant_id, action: "job.cancelled.kill_switch", entity: "jobs", entityId: String(job.id) });
        return "cancelled";
      }
    }

    if (handler.usesAi && job.tenant_id) await checkBudgetAlert(sql, job.tenant_id).catch(() => {}); // alert at 80 %, once a month
    if (handler.usesAi && !(await withinBudget(sql, job.tenant_id))) {
      await sql`update jobs set status = 'queued', run_after = now() + interval '1 hour',
                last_error = 'AI budget reached; deferred', updated_at = now() where id = ${job.id}`;
      return "deferred";
    }

    await handler.run({ sql, job, signal });
    await complete(sql, job.id);
    return "done";
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (e instanceof JobSkipped) {
      await sql`update jobs set status = 'cancelled', last_error = ${"skipped: " + msg}, updated_at = now() where id = ${job.id}`.catch(() => {});
      return "skipped";
    }
    try {
      const status = await fail(sql, job.id, msg);
      return status === "failed" ? "failed" : "retry";
    } catch {
      return "failed"; // DB unreachable: stuck-job recovery will requeue it.
    }
  }
}

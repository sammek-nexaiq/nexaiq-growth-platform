import "server-only";
import type postgres from "postgres";
import { enqueue, type Job } from "./queue";

/**
 * Enqueue the next step of a chained flow. The key is derived from the parent
 * job, so re-running a step never enqueues its successor twice.
 */
export async function chain(
  sql: postgres.Sql,
  parent: Job,
  type: string,
  payload: Record<string, unknown> = {},
  runAfter?: Date,
): Promise<string | null> {
  const root = (parent.payload.root as string | undefined) ?? parent.idempotency_key ?? `job-${parent.id}`;
  return enqueue(sql, {
    type,
    tenantId: parent.tenant_id,
    payload: { ...payload, root },
    idempotencyKey: `${type}:${root}`,
    runAfter,
  });
}

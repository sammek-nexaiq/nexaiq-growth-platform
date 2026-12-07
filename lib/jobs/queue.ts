import "server-only";
import type postgres from "postgres";

/**
 * Postgres-backed job queue (BUILD_PACK §7). Every function takes the `sql`
 * client so the same code runs in the worker, in server actions and in tests.
 */
export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export type Job = {
  id: string; // bigserial comes back as string
  tenant_id: string | null;
  type: string;
  payload: Record<string, unknown>;
  status: JobStatus;
  run_after: Date;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  idempotency_key: string | null;
  created_at: Date;
  updated_at: Date;
};

export type EnqueueInput = {
  type: string;
  tenantId?: string | null;
  payload?: Record<string, unknown>;
  /** Must already include the tenant (the DB unique key is (type, idempotency_key)). */
  idempotencyKey?: string | null;
  runAfter?: Date;
  maxAttempts?: number;
};

/** Insert a job; a duplicate idempotency key is a no-op and returns null. */
export async function enqueue(sql: postgres.Sql, input: EnqueueInput): Promise<string | null> {
  const rows = await sql<{ id: string }[]>`
    insert into jobs (tenant_id, type, payload, idempotency_key, run_after, max_attempts)
    values (
      ${input.tenantId ?? null},
      ${input.type},
      ${sql.json((input.payload ?? {}) as postgres.JSONValue)},
      ${input.idempotencyKey ?? null},
      ${input.runAfter ?? sql`now()`},
      ${input.maxAttempts ?? 5}
    )
    on conflict (type, idempotency_key) do nothing
    returning id`;
  return rows[0]?.id ?? null;
}

/** Claim up to `limit` ready jobs atomically (SKIP LOCKED: safe with many workers). */
export async function claim(sql: postgres.Sql, limit: number): Promise<Job[]> {
  if (limit <= 0) return [];
  return sql<Job[]>`
    update jobs set status = 'running', updated_at = now()
    where id in (
      select id from jobs
      where status = 'queued' and run_after <= now()
      order by run_after
      for update skip locked
      limit ${limit}
    )
    returning *`;
}

export async function complete(sql: postgres.Sql, id: string): Promise<void> {
  await sql`update jobs set status = 'done', last_error = null, updated_at = now() where id = ${id}`;
}

/** Exponential backoff: run_after = now() + 2^attempts minutes; `failed` after max_attempts. */
export async function fail(sql: postgres.Sql, id: string, error: string): Promise<JobStatus> {
  const rows = await sql<{ status: JobStatus }[]>`
    update jobs set
      attempts = attempts + 1,
      last_error = ${error.slice(0, 2000)},
      status = case when attempts + 1 >= max_attempts then 'failed' else 'queued' end,
      run_after = case when attempts + 1 >= max_attempts then run_after
                       else now() + (power(2, attempts + 1) * interval '1 minute') end,
      updated_at = now()
    where id = ${id}
    returning status`;
  return rows[0]?.status ?? "failed";
}

/** Put jobs back on the queue without counting an attempt (graceful shutdown). */
export async function requeue(sql: postgres.Sql, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await sql`update jobs set status = 'queued', updated_at = now() where id = any(${ids}::bigint[]) and status = 'running'`;
}

/** Crash recovery: jobs left `running` for longer than `minutes` go back to `queued`. */
export async function recoverStuck(sql: postgres.Sql, minutes = 30): Promise<number> {
  const rows = await sql`
    update jobs set status = 'queued', updated_at = now()
    where status = 'running' and updated_at < now() - (${minutes} * interval '1 minute')
    returning id`;
  return rows.length;
}

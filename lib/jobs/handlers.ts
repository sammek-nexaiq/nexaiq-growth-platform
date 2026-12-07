import "server-only";
import type postgres from "postgres";
import { audit } from "../audit";
import { discoveryHandlers } from "../discovery/jobs";
import { intakeHandlers } from "../intake/jobs";
import { learningHandlers } from "../learning/jobs";
import { metricsHandlers } from "../metrics/jobs";
import { outreachHandlers } from "../outreach/jobs";
import { researchHandlers } from "../research/jobs";
import type { Job } from "./queue";

export type JobContext = { sql: postgres.Sql; job: Job; signal: AbortSignal };

export type JobHandler = {
  run: (ctx: JobContext) => Promise<void>;
  /** Job sends or drafts outreach: skipped while the tenant's kill switch is on. */
  outreach?: boolean;
  /** Job calls a model: deferred while the tenant is over its AI budget. */
  usesAi?: boolean;
};

/**
 * Registry of job types the worker can run. Later phases add their handlers
 * here; the scheduler only enqueues types that are registered.
 */
export const handlers: Record<string, JobHandler> = {
  /** Phase 0 smoke test: enqueued from /app, proves app → Postgres → worker. */
  noop: {
    async run({ sql, job }) {
      await audit(sql, {
        tenantId: job.tenant_id,
        actorKind: "system",
        action: "job.noop.done",
        entity: "jobs",
        entityId: String(job.id),
        detail: { note: job.payload.note ?? null, worker: process.env.RAILWAY_SERVICE_NAME ?? "local" },
      });
    },
  },
  /** Scheduled liveness check: proves the scheduler enqueues once per slot. */
  heartbeat: {
    async run() {
      // Nothing to do; reaching `done` is the signal.
    },
  },
  ...discoveryHandlers,
  ...researchHandlers,
  ...outreachHandlers,
  ...intakeHandlers,
  ...metricsHandlers,
  ...learningHandlers,
};

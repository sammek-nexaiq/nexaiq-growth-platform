import "server-only";
import { fdaTotal, fetchFdaAll } from "../connectors/openfda";
import { chain } from "../jobs/chain";
import type { JobHandler } from "../jobs/handlers";
import { runFdaIngest } from "./ingest";
import { resolveFirms } from "./resolve";
import { scoreFirms } from "./score";

const log = (msg: string, extra: object = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));

function tenantOf(job: { tenant_id: string | null; type: string }): string {
  if (!job.tenant_id) throw new Error(`${job.type} needs a tenant`);
  return job.tenant_id;
}

/** Discovery flow (BUILD_PACK §4.1), one job per step, each chaining the next. */
export const discoveryHandlers: Record<string, JobHandler> = {
  /** Weekly entry point: starts the chain. */
  discovery: {
    async run({ sql, job }) {
      await chain(sql, job, "fda-ingest");
    },
  },
  "fda-ingest": {
    async run({ sql, job, signal }) {
      const res = await runFdaIngest(sql, tenantOf(job), { fetchAll: fetchFdaAll, total: fdaTotal, signal, log });
      log("fda-ingest done", { codes: res.codes.length, classification: res.classification, loads: res.loads });
      if (job.payload.chain !== false) await chain(sql, job, "resolve-firms");
    },
  },
  "resolve-firms": {
    async run({ sql, job }) {
      const res = await resolveFirms(sql, tenantOf(job));
      log("resolve-firms done", res);
      if (job.payload.chain !== false) await chain(sql, job, "score-firms");
    },
  },
  "score-firms": {
    async run({ sql, job }) {
      const res = await scoreFirms(sql, tenantOf(job));
      log("score-firms done", res);
      if (job.payload.chain !== false) await chain(sql, job, "research-firms");
    },
  },
};

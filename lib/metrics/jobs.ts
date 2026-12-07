import "server-only";
import { aiConfigured, runAgent } from "../ai";
import { digestWriter } from "../ai/prompts/digest-writer";
import { writeTabs } from "../connectors/sheets";
import type { JobHandler } from "../jobs/handlers";
import { JobSkipped } from "../jobs/runner";
import { mirrorTabs } from "../pipeline/mirror";
import { isPlaceholder } from "../tenant/config";
import { writeDigest } from "./digest";

const log = (msg: string, extra: object = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));

/** Reporting jobs (BUILD_PACK §7): nightly Sheet mirror, Monday digest. */
export const metricsHandlers: Record<string, JobHandler> = {
  "sheet-mirror": {
    async run({ sql, job, signal }) {
      if (!job.tenant_id) throw new JobSkipped("no tenant");
      const [t] = await sql<{ config: { sheet?: { spreadsheet_id?: string } } }[]>`select config from tenants where id = ${job.tenant_id}`;
      const id = t?.config.sheet?.spreadsheet_id;
      if (!id || isPlaceholder(id)) throw new JobSkipped("config.sheet.spreadsheet_id is not set");
      const res = await writeTabs(id, await mirrorTabs(sql, job.tenant_id), signal);
      log("sheet-mirror", res);
    },
  },
  digest: {
    async run({ sql, job }) {
      if (!job.tenant_id) throw new JobSkipped("no tenant");
      // The model is optional: without it (or over budget) code writes the text.
      const res = await writeDigest(sql, job.tenant_id, new Date(), aiConfigured() ? { runWriter: (input) => runAgent(sql, digestWriter, input) } : {});
      log("digest", { status: res.status, recipients: res.recipients, source: res.source });
    },
  },
};

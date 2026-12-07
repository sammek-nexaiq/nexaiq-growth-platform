import "server-only";
import { aiConfigured, runAgent } from "../ai";
import { firmResearcher } from "../ai/prompts/firm-researcher";
import { hunterDomainSearch } from "../connectors/hunter";
import { verifyEmail } from "../connectors/verifier";
import { fetchPage } from "../connectors/web";
import { enqueue } from "../jobs/queue";
import type { JobHandler } from "../jobs/handlers";
import { JobSkipped } from "../jobs/runner";
import { researchFirm } from "./research";

const log = (msg: string, extra: object = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));

/** Research (BUILD_PACK §4.1): Tier A only, new or older than research.refresh_days. */
export const researchHandlers: Record<string, JobHandler> = {
  "research-firms": {
    async run({ sql, job }) {
      if (!job.tenant_id) throw new Error("research-firms needs a tenant");
      const [t] = await sql<{ config: { research?: { refresh_days?: number } } }[]>`select config from tenants where id = ${job.tenant_id}`;
      const days = t.config.research?.refresh_days ?? 90;
      const due = await sql<{ firm_id: string }[]>`
        select s.firm_id from firm_scores s
        where s.run_id = (select max(id) from scoring_runs where tenant_id = ${job.tenant_id}) and s.tier = 'A'
          and not exists (select 1 from web_pages w where w.firm_id = s.firm_id and w.fetched_at > now() - (${days} * interval '1 day'))
        order by s.score desc`;
      const day = new Date().toISOString().slice(0, 10);
      let n = 0;
      for (const f of due) {
        if (await enqueue(sql, { type: "research-firm", tenantId: job.tenant_id, payload: { firm_id: f.firm_id }, idempotencyKey: `research-firm:${f.firm_id}:${day}`, maxAttempts: 3 })) n++;
      }
      log("research-firms enqueued", { due: due.length, enqueued: n });
    },
  },
  "research-firm": {
    usesAi: true,
    async run({ sql, job, signal }) {
      if (!aiConfigured()) throw new JobSkipped("ANTHROPIC_API_KEY is not set");
      const firmId = String(job.payload.firm_id ?? "");
      const [t] = await sql<{ config: { research?: { hunter_enabled?: boolean } } }[]>`select config from tenants where id = ${job.tenant_id}`;
      const res = await researchFirm(sql, firmId, {
        fetchPage,
        runAgent: (input) => runAgent(sql, firmResearcher, input),
        verifyEmail: (e) => verifyEmail(e, signal),
        hunter: t?.config.research?.hunter_enabled ? (d) => hunterDomainSearch(d, signal) : undefined,
        signal,
      });
      log("research-firm done", { firm: firmId, ...res });
      if (res.status === "agent_failed") throw new Error(`firm-researcher: ${res.error}`);
    },
  },
};

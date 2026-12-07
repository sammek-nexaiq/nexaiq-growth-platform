import "server-only";
import { aiConfigured, runAgent } from "../ai";
import { lessonReflector } from "../ai/prompts/lesson-reflector";
import { radarAnalyst } from "../ai/prompts/radar-analyst";
import type { JobHandler } from "../jobs/handlers";
import { JobSkipped } from "../jobs/runner";
import { reflectLessons } from "../lessons/reflect";
import { runRadar } from "../radar/run";
import { reseedCapabilityCodes } from "../tenant/reseed";

const log = (msg: string, extra: object = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));

/** Phase 8 jobs (BUILD_PACK §7): monthly radar, weekly lessons, config reseed after a settings save. */
export const learningHandlers: Record<string, JobHandler> = {
  radar: {
    usesAi: true,
    async run({ sql, job, signal }) {
      if (!job.tenant_id) throw new JobSkipped("no tenant");
      const [t] = await sql<{ config: { radar?: { enabled?: boolean } } }[]>`select config from tenants where id = ${job.tenant_id}`;
      if (!t?.config.radar?.enabled) throw new JobSkipped("radar.enabled is false");
      if (!aiConfigured()) throw new JobSkipped("ANTHROPIC_API_KEY is not set");
      log("radar", await runRadar(sql, job.tenant_id, new Date(), { runAnalyst: (i) => runAgent(sql, radarAnalyst, i) }, signal));
    },
  },
  lessons: {
    usesAi: true,
    async run({ sql, job }) {
      if (!job.tenant_id) throw new JobSkipped("no tenant");
      if (!aiConfigured()) throw new JobSkipped("ANTHROPIC_API_KEY is not set");
      log("lessons", await reflectLessons(sql, job.tenant_id, new Date(), { runReflector: (i) => runAgent(sql, lessonReflector, i) }));
    },
  },
  "config-reseed": {
    async run({ sql, job }) {
      if (!job.tenant_id) throw new JobSkipped("no tenant");
      log("config-reseed", await reseedCapabilityCodes(sql, job.tenant_id));
    },
  },
};

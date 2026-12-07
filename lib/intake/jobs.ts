import "server-only";
import { aiConfigured, runAgent } from "../ai";
import { fitChecker } from "../ai/prompts/fit-checker";
import { intakeExtractor } from "../ai/prompts/intake-extractor";
import { gmailFor } from "../outreach/mailbox";
import type { JobHandler } from "../jobs/handlers";
import { enqueue } from "../jobs/queue";
import { JobSkipped } from "../jobs/runner";
import { extractIntake } from "./extract";
import { fitCheckIntake } from "./fit";
import { draftIntakeReply } from "./reply";
import { notifyIntake } from "./notify";

const log = (msg: string, extra: object = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));

/** Intake jobs (BUILD_PACK §7): new intake → intake-extract → fit-check; emails in their own job. */
export const intakeHandlers: Record<string, JobHandler> = {
  "intake-extract": {
    usesAi: true,
    async run({ sql, job }) {
      if (!aiConfigured()) throw new JobSkipped("ANTHROPIC_API_KEY is not set");
      const id = String(job.payload.intake_id ?? "");
      const res = await extractIntake(sql, id, { runExtractor: (input) => runAgent(sql, intakeExtractor, input) });
      log("intake-extract", { intake: id, ...res });
      if (res.status === "done") await enqueue(sql, { type: "fit-check", tenantId: job.tenant_id, payload: { intake_id: id }, idempotencyKey: `fit-check:${id}` });
    },
  },
  "intake-notify": {
    async run({ sql, job }) {
      const id = String(job.payload.intake_id ?? "");
      log("intake-notify", { intake: id, ...(await notifyIntake(sql, id)) });
    },
  },
  "fit-check": {
    usesAi: true,
    async run({ sql, job }) {
      if (!aiConfigured()) throw new JobSkipped("ANTHROPIC_API_KEY is not set");
      const id = String(job.payload.intake_id ?? "");
      log("fit-check", { intake: id, ...(await fitCheckIntake(sql, id, { runFit: (input) => runAgent(sql, fitChecker, input) })) });
    },
  },
  /** Confirmed verdict → reply to the buyer as a Gmail draft (guarded). */
  "intake-reply": {
    outreach: true,
    async run({ sql, job, signal }) {
      const id = String(job.payload.intake_id ?? "");
      const res = await draftIntakeReply(sql, id, { gmail: (m) => gmailFor(sql, m, signal) });
      log("intake-reply", { intake: id, status: res.status });
    },
  },
};

import { z } from "zod";
import type { AgentSpec } from "../call";

/** Copied from prompts/reply-triage.md. Changing the wording means a new version. */
export const REPLY_LABELS = ["interested", "question", "later", "not_interested", "unsubscribe", "out_of_office", "bounce", "other"] as const;

export const replyTriageOutput = z.object({
  label: z.enum(REPLY_LABELS),
  asks: z.array(z.string()).max(5),
  wants_samples: z.boolean(),
  follow_up_after: z.string().nullable().describe("ISO date if they ask to be contacted later"),
  summary: z.string().max(200),
});
export type ReplyTriage = z.infer<typeof replyTriageOutput>;

export const replyTriage: AgentSpec<ReplyTriage> = {
  agent: "reply-triage",
  promptVersion: "reply-triage@1",
  tier: "fast",
  maxTokens: 500,
  effort: "low",
  output: replyTriageOutput,
  system: `You sort replies to sales emails. Choose one label.
- unsubscribe: any request to stop emailing, remove them, or similar, however polite.
- not_interested: a clear no without asking to stop.
- later: interested in principle but not now; extract a date if given.
- question: asks something before deciding.
- interested: wants to proceed, see samples, send a spec, or talk.
- out_of_office / bounce: automatic messages.
When unsure between unsubscribe and anything else, choose unsubscribe.`,
};

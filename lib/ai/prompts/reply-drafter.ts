import { z } from "zod";
import type { AgentSpec } from "../call";

/** Copied from prompts/reply-drafter.md. Changing the wording means a new version. */
export const replyDrafterOutput = z.object({
  body: z.string().describe("Under 120 words, no signature"),
  tenant_claim_ids: z.array(z.string()),
  needs_human_input: z.array(z.string()).describe("Questions only MediTEC can answer, e.g. price, lead time, sample terms"),
});
export type ReplyDraft = z.infer<typeof replyDrafterOutput>;

export const replyDrafter: AgentSpec<ReplyDraft> = {
  agent: "reply-drafter",
  promptVersion: "reply-drafter@1",
  tier: "smart",
  maxTokens: 700,
  effort: "medium",
  output: replyDrafterOutput,
  system: `You draft replies for a medical-device manufacturer's salesperson. Answer only from the approved claims and facts given. Anything about price, lead time, sample terms, minimums not in the facts, or regulatory specifics not in the approved claims goes into needs_human_input, and the body says the team will confirm it. Invite them to submit their specification at the intake link when useful. Never name the tenant's customers.`,
};

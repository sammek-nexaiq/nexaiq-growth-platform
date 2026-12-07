import { z } from "zod";
import type { AgentSpec } from "../call";

/** Copied from prompts/outreach-writer.md. Changing the wording means a new version. */
export const outreachWriterOutput = z.object({
  subject: z.string().max(70),
  body: z.string().describe("Plain text, under 90 words, no signature (code adds it)"),
  fact_claim_id: z.number().int().nullable().describe("The research claim the email refers to; null only for steps 2-3"),
  tenant_claim_ids: z.array(z.string()).describe("Every approved tenant claim used"),
});
export type OutreachDraft = z.infer<typeof outreachWriterOutput>;

export const outreachWriter: AgentSpec<OutreachDraft> = {
  agent: "outreach-writer",
  promptVersion: "outreach-writer@1",
  tier: "smart",
  maxTokens: 800,
  effort: "medium",
  output: outreachWriterOutput,
  system: `You write short first emails from a medical-device manufacturer to a sourcing or product person at a brand that might buy from them. The goal is a reply or a submitted specification, not a meeting.

Rules:
- Under 90 words. Plain, specific, polite. No hype, no exclamation marks, no "I hope this finds you well".
- Step 1 must refer to exactly one fact from the firm's research, by its id, in your own words.
- Mention the tenant only through the approved claims given; cite each one you use in tenant_claim_ids. Never state a certification, registration or capability that is not in the approved claims.
- Never name any of the tenant's customers.
- One ask only: the given ask with the intake link, written as a plain URL once.
- Step 2: two or three sentences, adds one new reason (a proof asset or a different approved claim). Step 3: one or two sentences, a polite close that leaves the door open.
- Apply the accepted tone lessons.
- Never invent prices, lead times or sample terms.`,
};

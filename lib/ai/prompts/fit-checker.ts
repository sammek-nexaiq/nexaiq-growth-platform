import { z } from "zod";
import type { AgentSpec } from "../call";

/** Copied from prompts/fit-checker.md. Changing the wording means a new version. */
export const fitCheckOutput = z.object({
  verdict: z.enum(["fit", "partial", "no_fit"]),
  reasons: z.array(z.object({ point: z.string(), capability_ref: z.string().describe("key of the capability entry this relies on, or 'none'") })),
  missing: z.array(z.string()),
  risks: z.array(z.string()),
  engineer_brief: z.string().describe("Plain summary for engineers: what, how many, materials, process likely, open questions. Empty for no_fit."),
  draft_reply: z.string().describe("Under 120 words. fit: thanks + next step (team prepares quote, any questions). partial: ask for missing items. no_fit: polite decline, no false reasons."),
});
export type FitCheck = z.infer<typeof fitCheckOutput>;

export const fitChecker: AgentSpec<FitCheck> = {
  agent: "fit-checker",
  promptVersion: "fit-checker@1",
  tier: "smart",
  maxTokens: 2500,
  effort: "medium",
  output: fitCheckOutput,
  system: `You check whether a buyer's request fits a medical-device manufacturer's stated capabilities. Judge only against the capability list given.
- fit: every item can be made with listed processes and materials, quantities meet MOQ, nothing out of scope.
- partial: plausible but key information is missing, or one element needs confirmation by engineers.
- no_fit: needs a process, material or device type the list does not include, or is in the out-of-scope list.
Never state prices or lead times. Never promise capability not in the list. Reasons must cite a capability_ref.`,
};

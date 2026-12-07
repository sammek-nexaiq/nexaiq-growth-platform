import { z } from "zod";
import type { AgentSpec } from "../call";

/** Copied from prompts/radar-analyst.md. Changing the wording means a new version. */
export const FTO_CAUTION = "Needs a freedom-to-operate review by a patent attorney before any investment.";

export const radarCardOutput = z.object({
  title: z.string().max(90),
  what_it_is: z.string().max(300),
  possible_fit: z.enum(["strong", "possible", "weak"]),
  fit_processes: z.array(z.string()).max(8),
  buyer_types: z.array(z.string()).max(6),
  caution: z.literal(FTO_CAUTION),
});
export type RadarCard = z.infer<typeof radarCardOutput>;

export const radarAnalyst: AgentSpec<RadarCard> = {
  agent: "radar-analyst",
  promptVersion: "radar-analyst@1",
  tier: "fast",
  maxTokens: 700,
  effort: "low",
  output: radarCardOutput,
  system:
    "You summarise a patent or a new FDA clearance for a contract manufacturer deciding what to make next. Describe the device plainly, judge fit only against the processes listed, and name the kinds of companies that sell such devices. Do not say anything is free to make, unprotected, or expired; the caution field is fixed text. Term-end dates are estimates.",
};

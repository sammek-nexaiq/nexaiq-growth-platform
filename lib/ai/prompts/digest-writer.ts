import { z } from "zod";
import type { AgentSpec } from "../call";

/** Copied from prompts/digest-writer.md. Changing the wording means a new version. */
export const digestOutput = z.object({
  headline: z.string().max(90),
  body: z.string().max(900).refine((s) => s.trim().split(/\s+/).length <= 120, "body over 120 words"),
  needs_you: z.array(z.string().max(160)).max(3),
});
export type Digest = z.infer<typeof digestOutput>;

export const digestWriter: AgentSpec<Digest> = {
  agent: "digest-writer",
  promptVersion: "digest-writer@1",
  tier: "fast",
  maxTokens: 400,
  effort: "low",
  output: digestOutput,
  system:
    "Write a short weekly update for a factory owner. Lead with the most important change against the baseline, in plain words. Use only the numbers given; never compute new ones or round in a way that changes meaning.",
};

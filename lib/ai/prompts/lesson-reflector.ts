import { z } from "zod";
import type { AgentSpec } from "../call";

/** Copied from prompts/lesson-reflector.md. Changing the wording means a new version. */
export const lessonReflectorOutput = z.object({
  lessons: z
    .array(
      z.object({
        kind: z.enum(["tone", "content", "capability"]),
        text: z.string().max(160).describe("One instruction, phrased so it can be added to a prompt"),
        evidence_count: z.number().int().min(2),
      }),
    )
    .max(5),
});
export type LessonProposals = z.infer<typeof lessonReflectorOutput>;

export const lessonReflector: AgentSpec<LessonProposals> = {
  agent: "lesson-reflector",
  promptVersion: "lesson-reflector@1",
  tier: "smart",
  maxTokens: 1200,
  effort: "medium",
  output: lessonReflectorOutput,
  system:
    "Find consistent patterns in how people changed AI drafts or overrode verdicts. Propose a lesson only if the same change appears at least twice. Never propose lessons that add claims, prices or capabilities; those come from the tenant's documents, not from edits. Lessons are proposals that a person will accept or reject.",
};

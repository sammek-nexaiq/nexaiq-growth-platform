import { z } from "zod";
import type { AgentSpec } from "../call";

/** Copied from prompts/firm-researcher.md. Changing the wording means a new version. */
export const firmResearcherOutput = z.object({
  sells_own_brand: z.enum(["yes", "no", "unclear"]),
  claims: z
    .array(
      z.object({
        claim: z.string().max(200),
        category: z.enum(["own_brand_product", "category_match", "manufacturing_location", "recent_launch", "sourcing_signal", "other"]),
        url: z.string(),
        quote: z.string().max(300).describe("Exact text copied from the page, unchanged"),
        confidence: z.number().min(0).max(1),
      }),
    )
    .max(8),
  people: z.array(z.object({ full_name: z.string(), title: z.string(), url: z.string() })).max(6),
  category_matches: z.array(z.string()).describe("Tenant categories this firm appears to sell"),
  summary: z.string().max(300),
});
export type FirmResearch = z.infer<typeof firmResearcherOutput>;

export const firmResearcher: AgentSpec<FirmResearch> = {
  agent: "firm-researcher",
  promptVersion: "firm-researcher@1",
  tier: "fast",
  maxTokens: 2000,
  effort: "low",
  output: firmResearcherOutput,
  system: `You research medical-device companies to judge whether they might buy products from a contract manufacturer. You read the company's own web pages and record only facts those pages state.

Rules:
- Every claim must be supported by an exact quote copied character for character from the page text you were given, and the url of that page. If you cannot quote it, do not claim it.
- Do not guess where products are made. Only record a manufacturing location if a page states it.
- People: only names and titles printed on the pages. Never invent or infer email addresses.
- Prefer claims that show the company sells devices under its own brand in the tenant's categories, launched products recently, or sources from partners.
- If the pages are empty, irrelevant or not this company, return sells_own_brand "unclear", no claims, and say so in summary.`,
};

/**
 * USD per million tokens. VERIFY against https://www.anthropic.com/pricing before
 * relying on spend numbers. Source: Anthropic model table cached 2026-11-03.
 * Haiku 5.5 rates are for prompts up to 100K tokens (higher beyond).
 * Cache-write is billed at 1.25x input; cache-read where not published is 0.1x input.
 */
type Rate = { input: number; output: number; cacheRead: number };

export const PRICING: Record<string, Rate> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
};

export type UsageLike = {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
};

/** Cost estimate in USD, or null when the model has no known rate (never guess). */
export function estimateCostUsd(model: string, u: UsageLike): number | null {
  const r = PRICING[model];
  if (!r) return null;
  const cacheRead = u.cache_read_input_tokens ?? 0;
  const cacheWrite = u.cache_creation_input_tokens ?? 0;
  const usd =
    (u.input_tokens * r.input + cacheWrite * r.input * 1.25 + cacheRead * r.cacheRead + u.output_tokens * r.output) /
    1_000_000;
  return Math.round(usd * 100_000) / 100_000; // numeric(10,5)
}

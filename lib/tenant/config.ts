import { z } from "zod";

/**
 * Shape of `tenants.config` (seeded from config/<tenant>.tenant.json).
 * Only the parts the platform reads today are strict; the rest passes through
 * so discovery-session edits never break the loader.
 */
export const productCodeSchema = z.object({
  product_code: z.string(),
  label: z.string().optional().default(""),
  strength: z.number().min(0).max(1),
});

export const tenantConfigSchema = z
  .object({
    slug: z.string().regex(/^[a-z0-9-]+$/),
    name: z.string().min(1),
    capabilities: z
      .object({ product_codes: z.array(productCodeSchema).default([]) })
      .passthrough(),
    scoring: z.object({
      weights_v1: z.record(z.string(), z.number().nonnegative()),
      tier_a_size: z.number().int().positive(),
      tier_a_min_score: z.number(),
    }),
    budget: z.object({ monthly_ai_usd_cap: z.number().positive() }).default({ monthly_ai_usd_cap: 50 }),
    radar: z.object({ enabled: z.boolean() }).passthrough().default({ enabled: false }),
  })
  .passthrough();

export type TenantConfig = z.infer<typeof tenantConfigSchema>;

/** Values still waiting for the discovery session, e.g. "TO_CONFIRM", "TO_FILL_FROM_FDA_LISTINGS". */
export function isPlaceholder(value: unknown): boolean {
  return typeof value === "string" && /^TO_[A-Z_]+/.test(value.trim());
}

/** Product codes that are real (FDA codes are three letters), placeholders dropped. */
export function realProductCodes(cfg: TenantConfig) {
  return cfg.capabilities.product_codes.filter(
    (c) => !isPlaceholder(c.product_code) && /^[A-Z]{3}$/.test(c.product_code),
  );
}

import { tenantConfigSchema } from "./config";

/**
 * Settings editor input (BUILD_PACK §8 /app/settings): the whole tenant
 * config as JSON. It must parse, pass the config schema, and keep its slug.
 * Returns the parsed object (passthrough keeps every field) and which
 * top-level sections changed, for the audit log.
 */
export const MAX_CONFIG_BYTES = 200_000;

export type ConfigCheck = { ok: true; config: Record<string, unknown>; changed: string[] } | { ok: false; error: string };

export function checkConfig(raw: string, current: Record<string, unknown>): ConfigCheck {
  if (Buffer.byteLength(raw) > MAX_CONFIG_BYTES) return { ok: false, error: "config is too large" };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (e) {
    return { ok: false, error: `not valid JSON (${e instanceof Error ? e.message : "parse error"})` };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: "config must be a JSON object" };
  const parsed = tenantConfigSchema.safeParse(value);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return { ok: false, error: `${i.path.join(".") || "config"}: ${i.message}` };
  }
  if (parsed.data.slug !== current.slug) return { ok: false, error: "slug cannot be changed here" };
  const config = value as Record<string, unknown>;
  const keys = new Set([...Object.keys(config), ...Object.keys(current)]);
  const changed = [...keys].filter((k) => JSON.stringify(config[k]) !== JSON.stringify(current[k])).sort();
  return { ok: true, config, changed };
}

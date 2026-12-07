/**
 * Scheduled per-tenant jobs run only when `tenants.config.automation[type]` is
 * exactly true. Default is off, so deploying a new handler never starts a
 * schedule by itself. Jobs started by a person (or chained from one) are not gated.
 */
export function automationEnabled(config: unknown, type: string): boolean {
  const a = (config as { automation?: Record<string, unknown> } | null)?.automation;
  return a?.[type] === true;
}

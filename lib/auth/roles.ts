/**
 * Role model (BUILD_PACK §3). Pure functions: no DB, no framework, so the
 * same rules apply in server actions, route handlers and the worker.
 */
export const ROLES = ["operator", "client_admin", "client_approver", "client_viewer"] as const;
export type Role = (typeof ROLES)[number];

export type Membership = { tenant_id: string | null; role: Role };

/** Ordered weakest → strongest for client roles. Operator is above all. */
const RANK: Record<Role, number> = {
  client_viewer: 1,
  client_approver: 2,
  client_admin: 3,
  operator: 4,
};

export function isOperator(ms: Membership[]): boolean {
  return ms.some((m) => m.role === "operator");
}

/** The strongest role a user holds for a tenant (operator applies to all tenants). */
export function roleFor(ms: Membership[], tenantId: string): Role | null {
  let best: Role | null = null;
  for (const m of ms) {
    if (m.role === "operator" || m.tenant_id === tenantId) {
      if (!best || RANK[m.role] > RANK[best]) best = m.role;
    }
  }
  return best;
}

/** True when the user holds `min` or a stronger role for the tenant. */
export function can(ms: Membership[], tenantId: string, min: Role): boolean {
  const r = roleFor(ms, tenantId);
  return r !== null && RANK[r] >= RANK[min];
}

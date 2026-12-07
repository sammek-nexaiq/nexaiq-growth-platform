import "server-only";
import { cookies } from "next/headers";
import { roleFor, type Role } from "@/lib/auth/roles";
import { sql, withUser } from "@/lib/db";
import type { AppUser } from "./session";

export const TENANT_COOKIE = "nx_tenant";

export type ActiveTenant = { id: string; slug: string; name: string; config: Record<string, unknown>; outreach_paused: boolean; role: Role };

/**
 * The tenant a screen works on: the one chosen in the cookie if this user can
 * see it, else the first visible one. Read under RLS, so a user can never pick
 * a tenant they have no membership for.
 */
export async function activeTenant(user: AppUser): Promise<ActiveTenant | null> {
  const wanted = (await cookies()).get(TENANT_COOKIE)?.value;
  const rows = await withUser(sql(), user.id, (tx) =>
    tx<Omit<ActiveTenant, "role">[]>`select id, slug, name, config, outreach_paused from tenants order by slug`,
  );
  const t = rows.find((r) => r.slug === wanted) ?? rows[0];
  if (!t) return null;
  const role = roleFor(user.memberships, t.id);
  return role ? { ...t, role } : null;
}

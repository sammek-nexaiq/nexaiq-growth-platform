import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/magic-link";
import type { Membership } from "@/lib/auth/roles";
import { sql, withUser } from "@/lib/db";

export const SESSION_COOKIE = "nx_session";

export type AppUser = { id: string; email: string; memberships: Membership[] };

export async function sessionId(): Promise<string | undefined> {
  return (await cookies()).get(SESSION_COOKIE)?.value;
}

/** Current user and their memberships (read under RLS), or redirect to /login. */
export async function requireUser(): Promise<AppUser> {
  const db = sql();
  const user = await getSessionUser(db, await sessionId());
  if (!user) redirect("/login");
  const memberships = await withUser(db, user.id, (tx) => tx<Membership[]>`select tenant_id, role from memberships`);
  return { ...user, memberships: [...memberships] };
}

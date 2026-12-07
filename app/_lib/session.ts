import "server-only";
import { redirect } from "next/navigation";
import type { Membership } from "@/lib/auth/roles";
import { supabaseServer } from "./supabase/server";

export type SessionUser = { id: string; email: string | null; memberships: Membership[] };

/** Current user and their memberships (read under RLS), or redirect to /login. */
export async function requireUser(): Promise<SessionUser> {
  const supabase = await supabaseServer();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) redirect("/login");
  const { data: ms } = await supabase.from("memberships").select("tenant_id, role").eq("user_id", data.user.id);
  return { id: data.user.id, email: data.user.email ?? null, memberships: (ms ?? []) as Membership[] };
}

import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { activeTenant } from "@/app/_lib/tenant";
import { requireUser } from "@/app/_lib/session";
import { can } from "@/lib/auth/roles";
import { signValue } from "@/lib/crypto";
import { authUrl, gmailConfigured } from "@/lib/connectors/gmail-oauth";

/** Start Gmail OAuth for the active tenant's outreach mailbox (admin or operator). */
export async function GET(req: Request) {
  const user = await requireUser();
  const tenant = await activeTenant(user);
  if (!tenant || !can(user.memberships, tenant.id, "client_admin")) return NextResponse.redirect(new URL("/app/outreach?error=forbidden", req.url));
  if (!gmailConfigured()) return NextResponse.redirect(new URL("/app/outreach?error=not_configured", req.url));
  const nonce = randomBytes(16).toString("hex");
  const state = signValue(`${tenant.id}:${user.id}:${nonce}:${Date.now() + 10 * 60_000}`);
  (await cookies()).set("nx_oauth", nonce, { httpOnly: true, secure: true, sameSite: "lax", path: "/app/outreach", maxAge: 600 });
  return NextResponse.redirect(authUrl(state, new URL("/app/outreach/callback", req.url).toString()));
}

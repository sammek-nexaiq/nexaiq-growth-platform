import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { requireUser } from "@/app/_lib/session";
import { audit } from "@/lib/audit";
import { can } from "@/lib/auth/roles";
import { encrypt, verifySigned } from "@/lib/crypto";
import { exchangeCode, profileEmail } from "@/lib/connectors/gmail-oauth";
import { sql } from "@/lib/db";

/** Google redirects here: check state, store the refresh token encrypted, record the mailbox. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const back = (q: string) => NextResponse.redirect(new URL(`/app/outreach?${q}`, req.url));
  const user = await requireUser();
  const jar = await cookies();
  const nonce = jar.get("nx_oauth")?.value;
  jar.delete({ name: "nx_oauth", path: "/app/outreach" });

  const state = verifySigned(url.searchParams.get("state") ?? "");
  const [tenantId, userId, stateNonce, exp] = (state ?? "").split(":");
  if (!state || !nonce || stateNonce !== nonce || userId !== user.id || Number(exp) < Date.now()) return back("error=state");
  if (!can(user.memberships, tenantId, "client_admin")) return back("error=forbidden");
  const code = url.searchParams.get("code");
  if (!code) return back(`error=${encodeURIComponent(url.searchParams.get("error") ?? "denied")}`);

  try {
    const redirectUri = new URL("/app/outreach/callback", req.url).toString();
    const tok = await exchangeCode(code, redirectUri);
    const address = await profileEmail(tok.accessToken);
    const db = sql();
    const [t] = await db<{ config: { sending?: { daily_cap_start?: number } } }[]>`select config from tenants where id = ${tenantId}`;
    const [m] = await db<{ id: string }[]>`
      insert into mailboxes (tenant_id, address, oauth_token_enc, daily_cap, connected_at, active)
      values (${tenantId}, ${address}, ${encrypt(tok.refreshToken)}, ${t?.config.sending?.daily_cap_start ?? 10}, now(), true)
      on conflict (tenant_id, lower(address)) do update set oauth_token_enc = excluded.oauth_token_enc, connected_at = now(), active = true, last_error = null
      returning id`;
    await audit(db, { tenantId, actor: user.id, actorKind: "user", action: "mailbox.connected", entity: "mailboxes", entityId: m.id, detail: { address } });
    return back("connected=1");
  } catch (e) {
    console.error(JSON.stringify({ msg: "gmail connect failed", error: (e as Error).message }));
    return back("error=exchange");
  }
}

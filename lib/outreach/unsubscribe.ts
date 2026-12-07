import "server-only";
import type postgres from "postgres";
import { audit } from "../audit";
import { suppress } from "./suppress";

/**
 * One-click unsubscribe by the token printed in every email (/u/[token]).
 * The token is the only credential, so the page reveals nothing but the
 * outcome. Safe to repeat.
 */
export async function unsubscribeByToken(sql: postgres.Sql, token: string, via: "page" | "one-click"): Promise<boolean> {
  if (!/^[a-f0-9]{16,64}$/.test(token)) return false;
  const [s] = await sql<{ tenant_id: string; email: string | null; id: string }[]>`
    select s.id, s.tenant_id, c.email from outreach_sequences s join contacts c on c.id = s.contact_id where s.unsubscribe_token = ${token}`;
  if (!s?.email) return false;
  const res = await suppress(sql, s.tenant_id, s.email, `unsubscribe link (${via})`);
  await audit(sql, { tenantId: s.tenant_id, actorKind: "system", action: "outreach.unsubscribe", entity: "outreach_sequences", entityId: s.id, detail: { via, cancelled: res.cancelled } });
  return true;
}

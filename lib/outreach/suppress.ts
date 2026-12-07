import "server-only";
import type postgres from "postgres";
import { domainFromEmail } from "../discovery/normalize";
import { enqueue } from "../jobs/queue";

type Sql = postgres.Sql | postgres.TransactionSql;

/**
 * Opt-outs are absolute (CLAUDE.md rule 10). Adds the address and its company
 * domain (not free-mail) to suppressions, cancels every unsent message to
 * them, stops their sequences, and queues deletion of drafts already in
 * Gmail so nobody can send one by mistake. Safe to call twice.
 */
export async function suppress(
  sql: Sql,
  tenantId: string,
  email: string,
  reason: string,
  opts: { domain?: boolean } = {},
): Promise<{ cancelled: number }> {
  const addr = email.trim().toLowerCase();
  const domain = opts.domain === false ? null : domainFromEmail(addr);
  await sql`insert into suppressions (tenant_id, value, kind, reason) values (${tenantId}, ${addr}, 'email', ${reason}) on conflict do nothing`;
  if (domain) await sql`insert into suppressions (tenant_id, value, kind, reason) values (${tenantId}, ${domain}, 'domain', ${reason}) on conflict do nothing`;

  const seqs = await sql<{ id: string }[]>`
    select s.id from outreach_sequences s join contacts c on c.id = s.contact_id
    where s.tenant_id = ${tenantId} and (lower(c.email) = ${addr} or (${domain}::text is not null and lower(split_part(c.email, '@', 2)) = ${domain}))`;
  const ids = seqs.map((s) => s.id);
  if (ids.length === 0) return { cancelled: 0 };

  await sql`update outreach_sequences set status = 'stopped' where id in ${sql(ids)} and status in ('active', 'replied')`;
  const cancelled = await sql<{ id: string; gmail_draft_id: string | null }[]>`
    update outreach_messages set status = 'cancelled', note = ${`suppressed: ${reason}`}
    where sequence_id in ${sql(ids)} and status in ('pending', 'drafted', 'blocked', 'in_gmail')
    returning id, gmail_draft_id`;
  const inGmail = cancelled.filter((m) => m.gmail_draft_id).map((m) => m.id);
  if (inGmail.length) {
    await enqueue(sql as postgres.Sql, { type: "gmail-drop-drafts", tenantId, payload: { message_ids: inGmail }, idempotencyKey: `gmail-drop-drafts:${inGmail.sort().join(",").slice(0, 400)}` });
  }
  return { cancelled: cancelled.length };
}

/** Suppression rows that match an address (by email or by its domain). */
export async function suppressionsFor(sql: Sql, tenantId: string, email: string): Promise<{ kind: "email" | "domain"; value: string }[]> {
  const addr = email.trim().toLowerCase();
  const domain = addr.split("@")[1] ?? "";
  return sql<{ kind: "email" | "domain"; value: string }[]>`
    select kind, value from suppressions
    where tenant_id = ${tenantId} and ((kind = 'email' and value = ${addr}) or (kind = 'domain' and (value = ${domain} or ${domain} like '%.' || value)))`;
}

/** Plain-language opt-out requests, caught by code even if the triage model is down or over budget. */
export const UNSUBSCRIBE_RE =
  /\b(unsubscribe|remove me|take me off|opt[ -]?out|stop (?:emailing|contacting|sending|writing)|do not (?:contact|email|write)|don'?t (?:contact|email|write))\b/i;

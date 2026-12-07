import "server-only";
import { join } from "node:path";
import type postgres from "postgres";
import { decrypt } from "../crypto";
import { env } from "../env";
import { liveGmail, type GmailClient } from "../connectors/gmail";
import { FakeGmail } from "../connectors/gmail-fake";
import { JobSkipped } from "../jobs/runner";

export type Mailbox = { id: string; tenant_id: string; address: string; history_id: string | null; daily_cap: number };

export async function activeMailbox(sql: postgres.Sql, tenantId: string, id?: string | null): Promise<Mailbox | null> {
  const [m] = await sql<Mailbox[]>`
    select id, tenant_id, address, history_id, daily_cap from mailboxes
    where tenant_id = ${tenantId} and active and (${id ?? null}::uuid is null or id = ${id ?? null})
    order by connected_at nulls last limit 1`;
  return m ?? null;
}

/**
 * Gmail client for a mailbox. Fixture mode keeps state in .outbox/gmail/<id>.json.
 * Live mode decrypts the stored refresh token (never logged).
 */
export async function gmailFor(sql: postgres.Sql, mailbox: Mailbox, signal?: AbortSignal): Promise<GmailClient> {
  if (env().CONNECTOR_MODE === "fixture") return new FakeGmail(mailbox.address, join(process.cwd(), ".outbox", "gmail", `${mailbox.id}.json`));
  if (!env().GOOGLE_CLIENT_ID || !env().GOOGLE_CLIENT_SECRET) throw new JobSkipped("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not set");
  if (!env().ENCRYPTION_KEY) throw new JobSkipped("ENCRYPTION_KEY is not set");
  const [row] = await sql<{ oauth_token_enc: Buffer | null }[]>`select oauth_token_enc from mailboxes where id = ${mailbox.id}`;
  if (!row?.oauth_token_enc) throw new JobSkipped(`mailbox ${mailbox.address} has no Gmail token; connect it in /app/outreach`);
  return liveGmail(decrypt(row.oauth_token_enc), signal);
}

export type GmailFactory = (mailbox: Mailbox) => Promise<GmailClient>;

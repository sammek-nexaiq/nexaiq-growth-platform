import "server-only";
import type postgres from "postgres";
import { activeMailbox, type GmailFactory } from "./mailbox";

/** Delete Gmail drafts of cancelled messages so nobody sends one by mistake. Returns drafts removed. */
export async function dropDrafts(sql: postgres.Sql, messageIds: string[], gmail: GmailFactory): Promise<number> {
  if (!messageIds.length) return 0;
  const rows = await sql<{ gmail_draft_id: string; mailbox_id: string; tenant_id: string }[]>`
    select m.gmail_draft_id, s.mailbox_id, m.tenant_id from outreach_messages m join outreach_sequences s on s.id = m.sequence_id
    where m.id in ${sql(messageIds)} and m.status = 'cancelled' and m.gmail_draft_id is not null and s.mailbox_id is not null`;
  let n = 0;
  for (const r of rows) {
    const mb = await activeMailbox(sql, r.tenant_id, r.mailbox_id);
    if (!mb) continue;
    const g = await gmail(mb);
    if (await g.getDraft(r.gmail_draft_id)) {
      await g.deleteDraft(r.gmail_draft_id);
      n++;
    }
  }
  return n;
}

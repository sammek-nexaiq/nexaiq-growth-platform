import "server-only";
import type postgres from "postgres";
import { addressOf, stripQuoted, type GmailClient, type GmailMessage } from "../connectors/gmail";
import { enqueue } from "../jobs/queue";
import type { Mailbox } from "./mailbox";
import { suppress, UNSUBSCRIBE_RE } from "./suppress";

/**
 * Gmail poll for one mailbox (BUILD_PACK §4.2), every 5 minutes:
 * 1. sent detection: a draft that disappeared and left a SENT message in its
 *    thread is marked sent with the final text; follow-ups get their dates.
 * 2. replies: new messages in outreach threads become `replies` rows and go
 *    to triage. Plain opt-out wording is suppressed here, in code, at once.
 * Runs even while outreach is paused: opt-outs must never wait.
 */
export type PollOutcome = { sent: number; deleted: number; replies: number; optOuts: number };

const DAY = 86_400_000;

export async function pollMailbox(sql: postgres.Sql, mailbox: Mailbox, gmail: GmailClient): Promise<PollOutcome> {
  const out: PollOutcome = { sent: 0, deleted: 0, replies: 0, optOuts: 0 };
  await detectSent(sql, mailbox, gmail, out);
  await readReplies(sql, mailbox, gmail, out);
  return out;
}

type Pending = { id: string; sequence_id: string; step: number; gmail_draft_id: string; gmail_thread_id: string; drafted_at: Date | null; tenant_id: string; firm_id: string; contact_email: string };

async function detectSent(sql: postgres.Sql, mailbox: Mailbox, gmail: GmailClient, out: PollOutcome) {
  const rows = await sql<Pending[]>`
    select m.id, m.sequence_id, m.step, m.gmail_draft_id, m.gmail_thread_id, m.drafted_at, m.tenant_id, s.firm_id, c.email as contact_email
    from outreach_messages m join outreach_sequences s on s.id = m.sequence_id join contacts c on c.id = s.contact_id
    where s.mailbox_id = ${mailbox.id} and m.status = 'in_gmail' and m.gmail_draft_id is not null`;
  for (const m of rows) {
    if (await gmail.getDraft(m.gmail_draft_id)) continue; // still a draft
    const known = new Set(
      (await sql<{ gmail_message_id: string }[]>`select gmail_message_id from outreach_messages where gmail_thread_id = ${m.gmail_thread_id} and gmail_message_id is not null`).map((r) => r.gmail_message_id),
    );
    const since = (m.drafted_at?.getTime() ?? 0) - 60_000;
    const sentMsg = (await gmail.getThread(m.gmail_thread_id))
      .filter((x) => x.labelIds.includes("SENT") && !known.has(x.id) && x.internalDate >= since)
      .sort((a, b) => a.internalDate - b.internalDate)[0];
    if (!sentMsg) {
      await sql`update outreach_messages set status = 'cancelled', note = 'draft deleted in Gmail without sending' where id = ${m.id}`;
      out.deleted++;
      continue;
    }
    await markSent(sql, m, sentMsg);
    out.sent++;
  }
}

async function markSent(sql: postgres.Sql, m: Pending, sent: GmailMessage) {
  const sentAt = new Date(sent.internalDate || Date.now());
  const body = sent.text.replace(/\r\n/g, "\n").split(/\n--\n/)[0].trim(); // final text without our signature
  await sql.begin(async (tx) => {
    await tx`update outreach_messages set status = 'sent', sent_at = ${sentAt}, gmail_message_id = ${sent.id}, sent_subject = ${sent.subject}, sent_body = ${body}
             where id = ${m.id}`;
    if (m.step === 1) {
      const [t] = await tx<{ config: { sending?: { followup_days?: number[] } } }[]>`select config from tenants where id = ${m.tenant_id}`;
      const days = t?.config.sending?.followup_days?.length ? t.config.sending.followup_days : [4, 10];
      for (const [i, step] of [2, 3].entries()) {
        await tx`update outreach_messages set due_at = ${new Date(sentAt.getTime() + (days[i] ?? 4 * (i + 1)) * DAY)} where sequence_id = ${m.sequence_id} and step = ${step} and status = 'pending'`;
      }
      await tx`insert into pipeline_events (tenant_id, firm_id, stage, note)
               select ${m.tenant_id}, ${m.firm_id}, 'contacted', 'first email sent from Gmail'
               where not exists (select 1 from pipeline_events where firm_id = ${m.firm_id} and stage = 'contacted')`;
    }
    if (m.step === 3) await tx`update outreach_sequences set status = 'completed' where id = ${m.sequence_id} and status = 'active'`;
  });
}

async function readReplies(sql: postgres.Sql, mailbox: Mailbox, gmail: GmailClient, out: PollOutcome) {
  if (!mailbox.history_id) {
    const p = await gmail.profile();
    await sql`update mailboxes set history_id = ${p.historyId} where id = ${mailbox.id}`;
    return;
  }
  const threads = new Map(
    (
      await sql<{ gmail_thread_id: string; sequence_id: string }[]>`
        select distinct m.gmail_thread_id, m.sequence_id from outreach_messages m join outreach_sequences s on s.id = m.sequence_id
        where s.mailbox_id = ${mailbox.id} and m.gmail_thread_id is not null`
    ).map((r) => [r.gmail_thread_id, r.sequence_id]),
  );

  let messages: GmailMessage[] = [];
  let nextHistory: string;
  const h = await gmail.history(mailbox.history_id);
  if ("expired" in h) {
    // History too old: rescan every tracked thread; replies already stored are skipped by their unique id.
    for (const t of threads.keys()) messages.push(...(await gmail.getThread(t)));
    nextHistory = (await gmail.profile()).historyId;
  } else {
    for (const ref of h.messages.filter((x) => threads.has(x.threadId))) {
      const msg = await gmail.getMessage(ref.id);
      if (msg) messages.push(msg);
    }
    nextHistory = h.historyId;
  }
  const me = mailbox.address.toLowerCase();
  messages = messages.filter((x) => !x.labelIds.includes("SENT") && !x.labelIds.includes("DRAFT") && addressOf(x.from) !== me);

  for (const msg of messages) {
    const sequenceId = threads.get(msg.threadId) ?? null;
    if (!sequenceId) continue;
    const text = stripQuoted(msg.text).slice(0, 20_000);
    const from = addressOf(msg.from);
    const [r] = await sql<{ id: string }[]>`
      insert into replies (tenant_id, sequence_id, gmail_message_id, gmail_thread_id, from_email, received_at, body_text)
      values (${mailbox.tenant_id}, ${sequenceId}, ${msg.id}, ${msg.threadId}, ${from}, ${new Date(msg.internalDate || Date.now())}, ${text})
      on conflict (gmail_message_id) do nothing returning id`;
    if (!r) continue;
    out.replies++;
    // Any reply pauses follow-ups until triage decides (an out-of-office puts the sequence back).
    await sql`update outreach_sequences set status = 'replied' where id = ${sequenceId} and status = 'active'`;
    if (UNSUBSCRIBE_RE.test(text)) {
      const [c] = await sql<{ email: string }[]>`select c.email from outreach_sequences s join contacts c on c.id = s.contact_id where s.id = ${sequenceId}`;
      await sql`update replies set label = 'unsubscribe', triage_source = 'keyword', triaged_at = now(), summary = 'opt-out wording found by code' where id = ${r.id}`;
      await suppress(sql, mailbox.tenant_id, from, "reply: unsubscribe");
      if (c?.email && c.email.toLowerCase() !== from) await suppress(sql, mailbox.tenant_id, c.email, "reply: unsubscribe");
      out.optOuts++;
      continue;
    }
    await enqueue(sql, { type: "reply-triage", tenantId: mailbox.tenant_id, payload: { reply_id: r.id }, idempotencyKey: `reply-triage:${r.id}` });
  }
  // Advance only after the whole batch is stored.
  await sql`update mailboxes set history_id = ${nextHistory}, last_error = null where id = ${mailbox.id}`;
}

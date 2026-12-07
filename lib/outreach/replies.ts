import "server-only";
import type postgres from "postgres";
import type { CallInput, CallResult } from "../ai";
import type { ReplyDraft } from "../ai/prompts/reply-drafter";
import type { ReplyTriage } from "../ai/prompts/reply-triage";
import { wrapUntrusted } from "../ai/untrusted";
import { buildMime } from "../connectors/gmail";
import { runGuard } from "../guard";
import { enqueue } from "../jobs/queue";
import { JobSkipped } from "../jobs/runner";
import { intakeLink, outreachSettings, signature, tenantContext } from "./context";
import { activeMailbox, type GmailFactory } from "./mailbox";
import { suppress, suppressionsFor } from "./suppress";

type ReplyRow = {
  id: string; tenant_id: string; sequence_id: string | null; gmail_message_id: string; gmail_thread_id: string | null; from_email: string;
  body_text: string; label: string | null; triaged_at: Date | null; suggested_draft_id: string | null;
  firm_id: string | null; contact_id: string | null; contact_email: string | null; mailbox_id: string | null; intake_token: string | null; unsubscribe_token: string | null;
};

async function loadReply(sql: postgres.Sql, id: string): Promise<ReplyRow> {
  const [r] = await sql<ReplyRow[]>`
    select r.id, r.tenant_id, r.sequence_id, r.gmail_message_id, r.gmail_thread_id, r.from_email, r.body_text, r.label, r.triaged_at, r.suggested_draft_id,
           s.firm_id, s.contact_id, c.email as contact_email, s.mailbox_id, s.intake_token, s.unsubscribe_token
    from replies r left join outreach_sequences s on s.id = r.sequence_id left join contacts c on c.id = s.contact_id where r.id = ${id}`;
  if (!r) throw new Error(`reply ${id} not found`);
  return r;
}

async function ourThread(sql: postgres.Sql, sequenceId: string | null): Promise<string> {
  if (!sequenceId) return "";
  const rows = await sql<{ step: number; sent_subject: string | null; sent_body: string | null }[]>`
    select step, sent_subject, sent_body from outreach_messages where sequence_id = ${sequenceId} and status = 'sent' order by step`;
  return rows.map((r) => `Subject: ${r.sent_subject ?? ""}\n${r.sent_body ?? ""}`).join("\n\n");
}

// ───────────── Triage ─────────────
export type TriageDeps = { runTriage: (input: CallInput) => Promise<CallResult<ReplyTriage>> };

/** Label one reply and act on it. Opt-outs and hard no's are suppressed at once. */
export async function triageReply(sql: postgres.Sql, replyId: string, deps: TriageDeps): Promise<{ label: string } | { skip: string }> {
  const r = await loadReply(sql, replyId);
  if (r.triaged_at) return { skip: `already triaged as ${r.label}` };
  const ours = await ourThread(sql, r.sequence_id);
  const res = await deps.runTriage({
    tenantId: r.tenant_id,
    messages: [{ role: "user", content: `Original email we sent: ${wrapUntrusted(ours || "(not found)", "our_email")}\nReply:\n${wrapUntrusted(r.body_text, "reply")}` }],
    ref: { table: "replies", id: r.id },
  });
  if (!res.ok) throw new Error(`reply-triage: ${res.status} ${res.error}`);
  const t = res.data;
  const followUp = t.follow_up_after && /^\d{4}-\d{2}-\d{2}/.test(t.follow_up_after) ? t.follow_up_after.slice(0, 10) : null;
  await sql`update replies set label = ${t.label}, asks = ${sql.json(t.asks)}, summary = ${t.summary}, wants_samples = ${t.wants_samples},
            follow_up_after = ${followUp}, ai_call_id = ${res.aiCallId}, triaged_at = now(), triage_source = 'agent' where id = ${r.id}`;
  await applyLabel(sql, r, t.label);
  return { label: t.label };
}

async function cancelFollowups(sql: postgres.Sql, sequenceId: string, why: string) {
  const rows = await sql<{ id: string; gmail_draft_id: string | null }[]>`
    update outreach_messages set status = 'cancelled', note = ${why} where sequence_id = ${sequenceId} and status in ('pending','drafted','blocked','in_gmail') returning id, gmail_draft_id`;
  const inGmail = rows.filter((x) => x.gmail_draft_id).map((x) => x.id);
  if (inGmail.length) await enqueue(sql, { type: "gmail-drop-drafts", payload: { message_ids: inGmail }, idempotencyKey: `gmail-drop-drafts:${inGmail.sort().join(",").slice(0, 400)}` });
}

async function applyLabel(sql: postgres.Sql, r: ReplyRow, label: string) {
  const seq = r.sequence_id;
  switch (label) {
    case "unsubscribe":
    case "not_interested":
      await suppress(sql, r.tenant_id, r.from_email, `reply: ${label}`);
      if (r.contact_email && r.contact_email.toLowerCase() !== r.from_email) await suppress(sql, r.tenant_id, r.contact_email, `reply: ${label}`);
      return;
    case "bounce":
      if (r.contact_id) await sql`update contacts set email_status = 'invalid' where id = ${r.contact_id}`;
      if (seq) {
        await sql`update outreach_sequences set status = 'stopped' where id = ${seq}`;
        await cancelFollowups(sql, seq, "bounced");
      }
      return;
    case "out_of_office":
      if (seq) await sql`update outreach_sequences set status = 'active' where id = ${seq} and status = 'replied'`;
      return;
    default: // interested, question, later, other: a person answered; no more automatic follow-ups
      if (seq) await cancelFollowups(sql, seq, `replied: ${label}`);
      if (r.firm_id) {
        await sql`insert into pipeline_events (tenant_id, firm_id, stage, note)
                  select ${r.tenant_id}, ${r.firm_id}, 'replied', ${`reply: ${label}`}
                  where not exists (select 1 from pipeline_events where firm_id = ${r.firm_id} and stage = 'replied')`;
      }
      if (label === "interested" || label === "question") {
        await enqueue(sql, { type: "reply-draft", tenantId: r.tenant_id, payload: { reply_id: r.id }, idempotencyKey: `reply-draft:${r.id}` });
      }
  }
}

// ───────────── Suggested reply (a Gmail draft in the thread) ─────────────
export type ReplyDraftDeps = { gmail: GmailFactory; runDrafter: (input: CallInput) => Promise<CallResult<ReplyDraft>> };

export async function draftReply(sql: postgres.Sql, replyId: string, deps: ReplyDraftDeps): Promise<{ status: "in_gmail" | "blocked" | "skip"; detail?: unknown }> {
  const r = await loadReply(sql, replyId);
  if (r.suggested_draft_id) return { status: "skip", detail: "draft exists" };
  if (!r.sequence_id || !r.gmail_thread_id || !r.unsubscribe_token || !r.intake_token) return { status: "skip", detail: "reply is not in an outreach thread" };
  const [t] = await sql<{ name: string; slug: string; config: unknown }[]>`select name, slug, config from tenants where id = ${r.tenant_id}`;
  const settings = outreachSettings(t.name, t.config);
  if (settings.missing.length) throw new JobSkipped(`tenant config needs: ${settings.missing.join(", ")}`);
  const mailbox = await activeMailbox(sql, r.tenant_id, r.mailbox_id);
  if (!mailbox) throw new JobSkipped("no Gmail mailbox connected");

  const ours = await ourThread(sql, r.sequence_id);
  const link = intakeLink(settings, t.slug, r.intake_token);
  const res = await deps.runDrafter({
    tenantId: r.tenant_id,
    tenantContext: tenantContext(settings, []),
    messages: [
      {
        role: "user",
        content:
          `Intake link: ${link}\nOur emails so far:\n${wrapUntrusted(ours, "our_emails")}\n` +
          `Their reply:\n${wrapUntrusted(r.body_text, "reply")}\nDraft our answer.`,
      },
    ],
    ref: { table: "replies", id: r.id },
  });
  if (!res.ok) throw new Error(`reply-drafter: ${res.status} ${res.error}`);
  const d = res.data;

  const [first] = await sql<{ sent_subject: string | null }[]>`select sent_subject from outreach_messages where sequence_id = ${r.sequence_id} and step = 1`;
  const baseSubject = (first?.sent_subject ?? "").replace(/^re:\s*/i, "");
  const guard = runGuard(
    {
      kind: "reply",
      to: r.from_email,
      subject: baseSubject,
      body: d.body,
      tenant_claim_ids: d.tenant_claim_ids,
      suppressions: await suppressionsFor(sql, r.tenant_id, r.from_email),
      sent_today: 0,
      daily_cap: 0, // answers to people who wrote to us are not cold sends
    },
    settings.guard,
  );
  await sql`update replies set needs_human_input = ${sql.json(d.needs_human_input)}, guard_failures = ${sql.json(guard.failures)} where id = ${r.id}`;
  if (!guard.passed) return { status: "blocked", detail: guard.failures };

  const gmail = await deps.gmail(mailbox);
  const theirs = await gmail.getMessage(r.gmail_message_id);
  const raw = buildMime({
    from: `${settings.senderName} <${mailbox.address}>`,
    to: r.from_email,
    subject: `Re: ${baseSubject}`,
    body: `${d.body.trim()}\n${signature(settings, r.unsubscribe_token)}`,
    inReplyTo: theirs?.messageIdHeader ?? null,
    references: theirs?.messageIdHeader ?? null,
    listUnsubscribeUrl: `${settings.appUrl}/u/${r.unsubscribe_token}/one-click`,
    listUnsubscribeMailto: mailbox.address,
  });
  const created = await gmail.createDraft(raw, r.gmail_thread_id);
  await sql`update replies set suggested_draft_id = ${created.draftId} where id = ${r.id}`;
  return { status: "in_gmail", detail: { draftId: created.draftId, needs_human_input: d.needs_human_input } };
}

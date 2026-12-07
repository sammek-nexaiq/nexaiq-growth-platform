import "server-only";
import type postgres from "postgres";
import type { CallInput, CallResult } from "../ai";
import type { OutreachDraft } from "../ai/prompts/outreach-writer";
import { wrapUntrusted } from "../ai/untrusted";
import { buildMime } from "../connectors/gmail";
import { nextOfficeWindow, runGuard } from "../guard";
import { JobSkipped } from "../jobs/runner";
import { BUCKET_RANK } from "../research/contacts";
import { intakeLink, outreachSettings, signature, tenantContext } from "./context";
import { activeMailbox, type GmailFactory } from "./mailbox";
import { suppressionsFor } from "./suppress";

const FAR_FUTURE = "infinity";

// ───────────── Start a sequence (review marked Good) ─────────────
export type StartOutcome = { status: "started" | "exists"; sequenceId: string; messageId: string } | { status: "not_good" | "no_contact" };

/**
 * One sequence per firm: the best verified contact (preferred role bucket),
 * three messages: step 1 due now, steps 2–3 dated when step 1 is sent.
 */
export async function startSequence(sql: postgres.Sql, firmId: string): Promise<StartOutcome> {
  const [firm] = await sql<{ tenant_id: string }[]>`select tenant_id from firms where id = ${firmId}`;
  if (!firm) throw new Error(`firm ${firmId} not found`);
  const [review] = await sql<{ decision: string }[]>`select decision from review_decisions where firm_id = ${firmId} order by decided_at desc, id desc limit 1`;
  if (review?.decision !== "good") return { status: "not_good" };

  const existing = await sql<{ id: string; message_id: string }[]>`
    select s.id, m.id as message_id from outreach_sequences s join outreach_messages m on m.sequence_id = s.id and m.step = 1 where s.firm_id = ${firmId} limit 1`;
  if (existing[0]) return { status: "exists", sequenceId: existing[0].id, messageId: existing[0].message_id };

  const contacts = await sql<{ id: string; email: string; role_bucket: keyof typeof BUCKET_RANK | null }[]>`
    select c.id, c.email, c.role_bucket from contacts c
    where c.firm_id = ${firmId} and c.email_status = 'verified' and c.email is not null
      and not exists (select 1 from suppressions x where x.tenant_id = c.tenant_id
        and ((x.kind = 'email' and x.value = lower(c.email)) or (x.kind = 'domain' and x.value = lower(split_part(c.email, '@', 2)))))`;
  const best = contacts.sort((a, b) => BUCKET_RANK[a.role_bucket ?? "other"] - BUCKET_RANK[b.role_bucket ?? "other"])[0];
  if (!best) return { status: "no_contact" };

  const mailbox = await activeMailbox(sql, firm.tenant_id);
  return sql.begin(async (tx) => {
    const [seq] = await tx<{ id: string }[]>`
      insert into outreach_sequences (tenant_id, firm_id, contact_id, mailbox_id) values (${firm.tenant_id}, ${firmId}, ${best.id}, ${mailbox?.id ?? null})
      on conflict (tenant_id, contact_id) do update set mailbox_id = coalesce(outreach_sequences.mailbox_id, excluded.mailbox_id)
      returning id`;
    for (const step of [1, 2, 3]) {
      await tx`insert into outreach_messages (tenant_id, sequence_id, step, due_at)
               values (${firm.tenant_id}, ${seq.id}, ${step}, ${step === 1 ? tx`now()` : tx`${FAR_FUTURE}::timestamptz`})
               on conflict (sequence_id, step) do nothing`;
    }
    const [m] = await tx<{ id: string }[]>`select id from outreach_messages where sequence_id = ${seq.id} and step = 1`;
    return { status: "started" as const, sequenceId: seq.id, messageId: m.id };
  });
}

// ───────────── Draft one message ─────────────
export type DraftDeps = {
  gmail: GmailFactory;
  runWriter: (input: CallInput) => Promise<CallResult<OutreachDraft>>;
  now?: () => Date;
};

export type DraftOutcome =
  | { status: "in_gmail"; draftId: string; sendAfter: Date | null }
  | { status: "blocked"; failures: { rule: string; detail: string }[] }
  | { status: "deferred"; until: Date }
  | { status: "skip"; reason: string };

type Row = {
  id: string; tenant_id: string; sequence_id: string; step: number; status: string; subject: string | null; body: string | null;
  fact_claim_id: string | null; tenant_claim_ids: string[]; gmail_draft_id: string | null;
  seq_status: string; mailbox_id: string | null; unsubscribe_token: string; intake_token: string;
  contact_email: string; contact_name: string | null; contact_title: string | null; email_status: string;
  firm_id: string; firm_name: string; tenant_name: string; slug: string; config: unknown;
};

export async function draftMessage(sql: postgres.Sql, messageId: string, deps: DraftDeps): Promise<DraftOutcome> {
  const now = deps.now?.() ?? new Date();
  const [m] = await sql<Row[]>`
    select m.id, m.tenant_id, m.sequence_id, m.step, m.status, m.subject, m.body, m.fact_claim_id, m.tenant_claim_ids, m.gmail_draft_id,
           s.status as seq_status, s.mailbox_id, s.unsubscribe_token, s.intake_token,
           c.email as contact_email, c.full_name as contact_name, c.title as contact_title, c.email_status,
           f.id as firm_id, f.name as firm_name, t.name as tenant_name, t.slug, t.config
    from outreach_messages m join outreach_sequences s on s.id = m.sequence_id join contacts c on c.id = s.contact_id
    join firms f on f.id = s.firm_id join tenants t on t.id = m.tenant_id where m.id = ${messageId}`;
  if (!m) throw new Error(`message ${messageId} not found`);
  if (!["pending", "drafted"].includes(m.status)) return { status: "skip", reason: `message is ${m.status}` };
  if (m.seq_status !== "active") {
    await sql`update outreach_messages set status = 'cancelled', note = ${`sequence ${m.seq_status}`} where id = ${m.id}`;
    return { status: "skip", reason: `sequence ${m.seq_status}` };
  }

  // Follow-ups only after the previous step went out, in the same thread.
  const prev = m.step > 1
    ? (await sql<{ status: string; gmail_thread_id: string | null; gmail_message_id: string | null; sent_subject: string | null; sent_body: string | null; step: number }[]>`
        select step, status, gmail_thread_id, gmail_message_id, sent_subject, sent_body from outreach_messages where sequence_id = ${m.sequence_id} and step < ${m.step} order by step`)
    : [];
  if (m.step > 1 && prev[prev.length - 1]?.status !== "sent") return { status: "skip", reason: "previous step not sent yet" };

  const settings = outreachSettings(m.tenant_name, m.config);
  if (settings.missing.length) throw new JobSkipped(`tenant config needs: ${settings.missing.join(", ")}`);
  const mailbox = await activeMailbox(sql, m.tenant_id, m.mailbox_id);
  if (!mailbox) throw new JobSkipped("no Gmail mailbox connected");
  if (!m.mailbox_id) await sql`update outreach_sequences set mailbox_id = ${mailbox.id} where id = ${m.sequence_id}`;

  const claims = await sql<{ id: string; claim: string }[]>`
    select id, claim from research_claims where firm_id = ${m.firm_id} and quote_verified and coalesce(check_result, 'correct') <> 'wrong' order by confidence desc, id`;
  const claimIds = new Set(claims.map((c) => String(c.id)));
  const link = intakeLink(settings, m.slug, m.intake_token);

  // 1. Text: written once and stored before anything leaves the building, so a re-run never pays twice.
  let draft = m.body ? { subject: m.subject ?? "", body: m.body, fact_claim_id: m.fact_claim_id ? Number(m.fact_claim_id) : null, tenant_claim_ids: m.tenant_claim_ids } : null;
  if (!draft) {
    if (m.step === 1 && claims.length === 0) {
      await sql`update outreach_messages set status = 'blocked', note = 'no verified research claim to write from' where id = ${m.id}`;
      return { status: "blocked", failures: [{ rule: "fact_claim", detail: "firm has no verified research claims" }] };
    }
    const lessons = await sql<{ text: string }[]>`select text from lessons where tenant_id = ${m.tenant_id} and status = 'accepted' and kind in ('tone','content') order by decided_at desc nulls last limit 10`;
    const sent = prev.filter((p) => p.status === "sent").map((p) => `Step ${p.step}. Subject: ${p.sent_subject ?? ""}\n${p.sent_body ?? ""}`);
    const firstName = (m.contact_name ?? "").trim().split(/\s+/)[0] || "there";
    const user =
      `Step ${m.step}. To ${firstName}, ${m.contact_title ?? "unknown title"} at ${m.firm_name}.\n` +
      `Research claims (use one for step 1):\n${claims.map((c) => `- [${c.id}] ${c.claim}`).join("\n") || "- none"}\n` +
      `Ask: ${settings.ask} Link: ${link}\n` +
      (sent.length ? `Previous messages as sent:\n${wrapUntrusted(sent.join("\n\n"), "sent_thread")}\n` : "");
    const res = await deps.runWriter({
      tenantId: m.tenant_id,
      tenantContext: tenantContext(settings, lessons.map((l) => l.text)),
      messages: [{ role: "user", content: user }],
      ref: { table: "outreach_messages", id: m.id },
    });
    if (!res.ok) throw new Error(`outreach-writer: ${res.status} ${res.error}`);
    draft = res.data;
    await sql`update outreach_messages set subject = ${draft.subject}, body = ${draft.body}, fact_claim_id = ${draft.fact_claim_id != null && claimIds.has(String(draft.fact_claim_id)) ? draft.fact_claim_id : null},
              tenant_claim_ids = ${draft.tenant_claim_ids}, ai_call_id = ${res.aiCallId}, status = 'drafted' where id = ${m.id}`;
  }

  // 2. Guard (code). Follow-ups reuse step 1's subject so they stay in the thread.
  const first = prev.find((p) => p.step === 1);
  const subject = m.step > 1 && first?.sent_subject ? `Re: ${first.sent_subject.replace(/^re:\s*/i, "")}` : draft.subject;
  const factOk = draft.fact_claim_id == null ? m.step > 1 : claimIds.has(String(draft.fact_claim_id));
  const [today] = await sql<{ n: number }[]>`
    select count(*)::int as n from outreach_messages x join outreach_sequences s on s.id = x.sequence_id
    where s.mailbox_id = ${mailbox.id} and x.drafted_at >= date_trunc('day', ${now}::timestamptz)`;
  const guard = runGuard(
    {
      kind: "outreach",
      to: m.contact_email,
      subject: subject.replace(/^re:\s*/i, ""),
      body: draft.body,
      tenant_claim_ids: draft.tenant_claim_ids,
      contact_status: m.email_status,
      suppressions: await suppressionsFor(sql, m.tenant_id, m.contact_email),
      fact_claim_ok: factOk,
      sent_today: today.n,
      daily_cap: mailbox.daily_cap,
    },
    settings.guard,
  );
  await sql`insert into guard_results (tenant_id, message_id, passed, failures) values (${m.tenant_id}, ${m.id}, ${guard.passed}, ${sql.json(guard.failures)})`;
  if (guard.deferOnly) {
    const until = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 1));
    await sql`update outreach_messages set due_at = ${until}, note = 'daily cap reached; drafting tomorrow' where id = ${m.id}`;
    return { status: "deferred", until };
  }
  if (!guard.passed) {
    await sql`update outreach_messages set status = 'blocked', note = ${guard.failures.map((f) => f.rule).join(", ")} where id = ${m.id}`;
    return { status: "blocked", failures: guard.failures };
  }

  // 3. Into Gmail as a draft (never sent by us). Skipped if a previous run already created it.
  const window = nextOfficeWindow(now, settings.officeHours);
  const sendAfter = window.getTime() > now.getTime() ? window : null;
  if (m.gmail_draft_id) return { status: "in_gmail", draftId: m.gmail_draft_id, sendAfter };
  const gmail = await deps.gmail(mailbox);
  let inReplyTo: string | null = null;
  const last = prev.filter((p) => p.status === "sent").pop();
  if (last?.gmail_message_id) inReplyTo = (await gmail.getMessage(last.gmail_message_id))?.messageIdHeader ?? null;
  const raw = buildMime({
    from: `${settings.senderName} <${mailbox.address}>`,
    to: m.contact_name ? `${m.contact_name} <${m.contact_email}>` : m.contact_email,
    subject,
    body: `${draft.body.trim()}\n${signature(settings, m.unsubscribe_token)}`,
    inReplyTo,
    references: inReplyTo,
    listUnsubscribeUrl: `${settings.appUrl}/u/${m.unsubscribe_token}/one-click`,
    listUnsubscribeMailto: mailbox.address,
  });
  const created = await gmail.createDraft(raw, first?.gmail_thread_id ?? null);
  await sql`update outreach_messages set status = 'in_gmail', gmail_draft_id = ${created.draftId}, gmail_thread_id = ${created.threadId},
            drafted_at = ${now}, send_after = ${sendAfter}, note = ${sendAfter ? `send after ${sendAfter.toISOString()} (recipient office hours)` : null}
            where id = ${m.id}`;
  return { status: "in_gmail", draftId: created.draftId, sendAfter };
}

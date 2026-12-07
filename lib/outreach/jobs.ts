import "server-only";
import { aiConfigured, runAgent } from "../ai";
import { outreachWriter } from "../ai/prompts/outreach-writer";
import { replyDrafter } from "../ai/prompts/reply-drafter";
import { replyTriage } from "../ai/prompts/reply-triage";
import { inOfficeHours } from "../guard";
import type { JobHandler } from "../jobs/handlers";
import { enqueue } from "../jobs/queue";
import { JobSkipped } from "../jobs/runner";
import { outreachSettings } from "./context";
import { draftMessage, startSequence } from "./draft";
import { dropDrafts } from "./drop";
import { activeMailbox, gmailFor, type Mailbox } from "./mailbox";
import { pollMailbox } from "./poll";
import { draftReply, triageReply } from "./replies";

const log = (msg: string, extra: object = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));
const hourSlot = () => new Date().toISOString().slice(0, 13);

/**
 * Outreach jobs (BUILD_PACK §4.2 and §7). Drafting jobs are `outreach` (stopped
 * by the kill switch). Polling, triage and draft removal are not: an opt-out
 * must be honoured even while outreach is paused or over budget.
 */
export const outreachHandlers: Record<string, JobHandler> = {
  /** Review marked Good → sequence + step 1 draft. */
  "outreach-start": {
    outreach: true,
    async run({ sql, job }) {
      const firmId = String(job.payload.firm_id ?? "");
      const res = await startSequence(sql, firmId);
      log("outreach-start", { firm: firmId, ...res });
      if (res.status === "no_contact") throw new JobSkipped("no verified contact for this firm");
      if (res.status === "started" || res.status === "exists") {
        await enqueue(sql, { type: "outreach-draft", tenantId: job.tenant_id, payload: { message_id: res.messageId }, idempotencyKey: `outreach-draft:${res.messageId}:start` });
      }
    },
  },

  "outreach-draft": {
    outreach: true,
    usesAi: true,
    async run({ sql, job, signal }) {
      if (!aiConfigured()) throw new JobSkipped("ANTHROPIC_API_KEY is not set");
      const messageId = String(job.payload.message_id ?? "");
      const res = await draftMessage(sql, messageId, {
        gmail: (m) => gmailFor(sql, m, signal),
        runWriter: (input) => runAgent(sql, outreachWriter, input),
      });
      log("outreach-draft", { message: messageId, ...res });
    },
  },

  /** Hourly: due drafts (follow-ups inside recipients' office hours; step 1 retries). */
  followups: {
    outreach: true,
    async run({ sql, job }) {
      if (!job.tenant_id) throw new Error("followups needs a tenant");
      const [t] = await sql<{ name: string; config: unknown }[]>`select name, config from tenants where id = ${job.tenant_id}`;
      const settings = outreachSettings(t.name, t.config);
      if (settings.missing.length) throw new JobSkipped(`tenant config needs: ${settings.missing.join(", ")}`);
      if (!(await activeMailbox(sql, job.tenant_id))) throw new JobSkipped("no Gmail mailbox connected");
      const due = await sql<{ id: string; step: number }[]>`
        select m.id, m.step from outreach_messages m join outreach_sequences s on s.id = m.sequence_id
        where m.tenant_id = ${job.tenant_id} and s.status = 'active' and m.status in ('pending','drafted') and m.due_at <= now()
          and (m.step = 1 or exists (select 1 from outreach_messages p where p.sequence_id = m.sequence_id and p.step = m.step - 1 and p.status = 'sent'))
        order by m.due_at limit 200`;
      const open = inOfficeHours(new Date(), settings.officeHours);
      let n = 0;
      for (const m of due) {
        if (m.step > 1 && !open) continue;
        if (await enqueue(sql, { type: "outreach-draft", tenantId: job.tenant_id, payload: { message_id: m.id }, idempotencyKey: `outreach-draft:${m.id}:${hourSlot()}` })) n++;
      }
      log("followups", { due: due.length, enqueued: n, office_hours_open: open });
    },
  },

  /** Every 5 minutes: sent detection and replies, per connected mailbox. */
  "gmail-poll": {
    async run({ sql, job, signal }) {
      if (!job.tenant_id) throw new Error("gmail-poll needs a tenant");
      const boxes = await sql<Mailbox[]>`select id, tenant_id, address, history_id, daily_cap from mailboxes where tenant_id = ${job.tenant_id} and active`;
      for (const m of boxes) {
        try {
          const res = await pollMailbox(sql, m, await gmailFor(sql, m, signal));
          log("gmail-poll", { mailbox: m.id, ...res });
        } catch (e) {
          if (e instanceof JobSkipped) throw e;
          await sql`update mailboxes set last_error = ${(e as Error).message.slice(0, 500)} where id = ${m.id}`;
          throw e;
        }
      }
    },
  },

  "reply-triage": {
    usesAi: true,
    async run({ sql, job }) {
      if (!aiConfigured()) throw new JobSkipped("ANTHROPIC_API_KEY is not set");
      const id = String(job.payload.reply_id ?? "");
      log("reply-triage", { reply: id, ...(await triageReply(sql, id, { runTriage: (input) => runAgent(sql, replyTriage, input) })) });
    },
  },

  "reply-draft": {
    outreach: true,
    usesAi: true,
    async run({ sql, job, signal }) {
      if (!aiConfigured()) throw new JobSkipped("ANTHROPIC_API_KEY is not set");
      const id = String(job.payload.reply_id ?? "");
      const res = await draftReply(sql, id, { gmail: (m) => gmailFor(sql, m, signal), runDrafter: (input) => runAgent(sql, replyDrafter, input) });
      log("reply-draft", { reply: id, status: res.status });
    },
  },

  /** Remove drafts of cancelled messages from Gmail so nobody sends them by mistake. */
  "gmail-drop-drafts": {
    async run({ sql, job, signal }) {
      const ids = (job.payload.message_ids as string[] | undefined) ?? [];
      const removed = await dropDrafts(sql, ids, (m) => gmailFor(sql, m, signal));
      log("gmail-drop-drafts", { messages: ids.length, removed });
    },
  },
};

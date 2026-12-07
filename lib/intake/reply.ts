import "server-only";
import type postgres from "postgres";
import { buildMime } from "../connectors/gmail";
import { runGuard } from "../guard";
import { JobSkipped } from "../jobs/runner";
import { outreachSettings, signature } from "../outreach/context";
import { activeMailbox, type GmailFactory } from "../outreach/mailbox";
import { suppressionsFor } from "../outreach/suppress";

/**
 * After MediTEC confirms a verdict, the fit-checker's draft reply goes to the
 * buyer as a Gmail draft, through the same guard as outreach. Never sent by
 * us; a no_fit decline is a draft like any other. Overridden verdicts get no
 * automatic draft (the text was written for the other verdict).
 */
export async function draftIntakeReply(sql: postgres.Sql, intakeId: string, deps: { gmail: GmailFactory }): Promise<{ status: "in_gmail" | "blocked" | "skip"; detail?: unknown }> {
  const [r] = await sql<{ id: string; tenant_id: string; email: string; contact_name: string; verdict: string; confirmed_verdict: string | null; result: { draft_reply: string; reasons: unknown[] }; reply_draft_id: string | null; unsubscribe_token: string | null; item: string | null; tenant_name: string; config: unknown }[]>`
    select f.id, f.tenant_id, i.email, i.contact_name, f.verdict, f.confirmed_verdict, f.result, f.reply_draft_id, s.unsubscribe_token,
           (sp.spec->'items'->0->>'description') as item, t.name as tenant_name, t.config
    from fit_checks f join intakes i on i.id = f.intake_id join tenants t on t.id = f.tenant_id
    left join intake_specs sp on sp.intake_id = i.id left join outreach_sequences s on s.id = i.sequence_id
    where f.intake_id = ${intakeId}`;
  if (!r) throw new Error(`no fit check for intake ${intakeId}`);
  if (r.reply_draft_id) return { status: "skip", detail: "draft exists" };
  if (!r.confirmed_verdict) return { status: "skip", detail: "verdict not confirmed" };
  if (r.confirmed_verdict !== r.verdict) return { status: "skip", detail: "verdict overridden; write the reply by hand" };

  const settings = outreachSettings(r.tenant_name, r.config);
  if (settings.missing.length) throw new JobSkipped(`tenant config needs: ${settings.missing.join(", ")}`);
  const mailbox = await activeMailbox(sql, r.tenant_id);
  if (!mailbox) throw new JobSkipped("no Gmail mailbox connected");

  const subject = `Your request to ${settings.company}${r.item ? `: ${r.item}` : ""}`.slice(0, 70);
  const guard = runGuard(
    {
      kind: "reply",
      to: r.email,
      subject,
      body: r.result.draft_reply,
      tenant_claim_ids: [],
      suppressions: await suppressionsFor(sql, r.tenant_id, r.email),
      sent_today: 0,
      daily_cap: 0,
    },
    settings.guard,
  );
  await sql`update fit_checks set reply_guard = ${sql.json(guard.failures)} where id = ${r.id}`;
  if (!guard.passed) return { status: "blocked", detail: guard.failures };

  const gmail = await deps.gmail(mailbox);
  const raw = buildMime({
    from: `${settings.senderName} <${mailbox.address}>`,
    to: `${r.contact_name} <${r.email}>`,
    subject,
    body: `${r.result.draft_reply.trim()}\n${signature(settings, null)}`,
  });
  const created = await gmail.createDraft(raw, null);
  await sql`update fit_checks set reply_draft_id = ${created.draftId} where id = ${r.id}`;
  return { status: "in_gmail", detail: { draftId: created.draftId } };
}

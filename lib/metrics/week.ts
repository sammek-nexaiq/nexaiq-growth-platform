import "server-only";
import type postgres from "postgres";

/**
 * Weekly numbers for the dashboard and digest (BUILD_PACK §4.5). Weeks run
 * Monday 00:00 to Monday 00:00 India time. All numbers come from code; the
 * digest model only words them.
 */
export const METRICS = [
  { key: "verified_contacts", label: "Verified contacts", unit: "" },
  { key: "emails_sent", label: "Emails sent", unit: "" },
  { key: "reply_rate", label: "Reply rate", unit: "%" },
  { key: "intakes", label: "Intakes", unit: "" },
  { key: "complete_intake_share", label: "Complete intakes", unit: "%" },
  { key: "hours_to_first_answer", label: "Hours to first answer", unit: "h" },
  { key: "quotes", label: "Quotes", unit: "" },
  { key: "sample_requests", label: "Sample requests", unit: "" },
  { key: "ai_spend_usd", label: "AI spend", unit: "USD" },
] as const;
export type MetricKey = (typeof METRICS)[number]["key"];
export type Week = Record<MetricKey, number | null> & { replies: number; from: Date; to: Date };

const IST_MS = 330 * 60_000;

/** Monday 00:00 IST of the week containing `at`, as a UTC instant. */
export function weekStart(at: Date): Date {
  const local = new Date(at.getTime() + IST_MS);
  const dow = (local.getUTCDay() + 6) % 7; // Monday = 0
  const monday = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - dow);
  return new Date(monday - IST_MS);
}

export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);
const round = (v: number | null, dp = 1) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** dp) / 10 ** dp);

export async function weekMetrics(sql: postgres.Sql | postgres.TransactionSql, tenantId: string, from: Date): Promise<Week> {
  const to = addDays(from, 7);
  const [r] = await sql<{ verified: number; sent: number; replies: number; intakes: number; complete: number; hours: string | null; quotes: number; samples: number; spend: string | null }[]>`
    select
      (select count(*)::int from contacts where tenant_id = ${tenantId} and email_status = 'verified' and created_at >= ${from} and created_at < ${to}) as verified,
      (select count(*)::int from outreach_messages where tenant_id = ${tenantId} and sent_at >= ${from} and sent_at < ${to}) as sent,
      (select count(*)::int from replies where tenant_id = ${tenantId} and received_at >= ${from} and received_at < ${to}
         and coalesce(label, '') not in ('out_of_office', 'bounce')) as replies,
      (select count(*)::int from intakes where tenant_id = ${tenantId} and submitted_at >= ${from} and submitted_at < ${to}) as intakes,
      (select count(*)::int from intakes i join intake_specs s on s.intake_id = i.id
         where i.tenant_id = ${tenantId} and i.submitted_at >= ${from} and i.submitted_at < ${to} and cardinality(s.missing) = 0) as complete,
      (select avg(extract(epoch from f.confirmed_at - i.submitted_at) / 3600) from fit_checks f join intakes i on i.id = f.intake_id
         where f.tenant_id = ${tenantId} and f.confirmed_at >= ${from} and f.confirmed_at < ${to}) as hours,
      (select count(*)::int from pipeline_events where tenant_id = ${tenantId} and stage = 'quoted' and occurred_at >= ${from} and occurred_at < ${to}) as quotes,
      (select count(*)::int from pipeline_events where tenant_id = ${tenantId} and stage = 'sample_requested' and occurred_at >= ${from} and occurred_at < ${to}) as samples,
      (select sum(cost_usd) from ai_calls where tenant_id = ${tenantId} and created_at >= ${from} and created_at < ${to}) as spend`;
  return {
    from,
    to,
    replies: r.replies,
    verified_contacts: r.verified,
    emails_sent: r.sent,
    reply_rate: r.sent ? round((100 * r.replies) / r.sent) : null,
    intakes: r.intakes,
    complete_intake_share: r.intakes ? round((100 * r.complete) / r.intakes) : null,
    hours_to_first_answer: round(r.hours == null ? null : Number(r.hours)),
    quotes: r.quotes,
    sample_requests: r.samples,
    ai_spend_usd: round(Number(r.spend ?? 0), 2),
  };
}

export async function baselines(sql: postgres.Sql | postgres.TransactionSql, tenantId: string): Promise<Partial<Record<MetricKey, number>>> {
  const rows = await sql<{ metric: string; value: string }[]>`select metric, value from baselines where tenant_id = ${tenantId}`;
  return Object.fromEntries(rows.map((r) => [r.metric, Number(r.value)]));
}

/** What is waiting for a person, with links. */
export async function needsYou(sql: postgres.Sql | postgres.TransactionSql, tenantId: string): Promise<{ label: string; count: number; href: string }[]> {
  const [n] = await sql<Record<string, number>[]>`
    select
      (select count(*)::int from firm_scores s where s.run_id = (select max(id) from scoring_runs where tenant_id = ${tenantId}) and s.tier = 'A'
         and not exists (select 1 from review_decisions r where r.firm_id = s.firm_id)) as review,
      (select count(*)::int from outreach_messages where tenant_id = ${tenantId} and status = 'in_gmail') as drafts,
      (select count(*)::int from outreach_messages where tenant_id = ${tenantId} and status = 'blocked') as blocked,
      (select count(*)::int from replies where tenant_id = ${tenantId} and label in ('interested','question') and jsonb_array_length(coalesce(needs_human_input, '[]'::jsonb)) > 0) as answers,
      (select count(*)::int from fit_checks where tenant_id = ${tenantId} and confirmed_verdict is null) as fits,
      (select count(*)::int from lessons where tenant_id = ${tenantId} and status = 'proposed') as lessons,
      (select count(*)::int from firm_merge_review where tenant_id = ${tenantId} and decision is null) as merges`;
  return [
    { label: "Tier A firms to review", count: n.review, href: "/app/review" },
    { label: "Drafts waiting in Gmail", count: n.drafts, href: "/app/outreach" },
    { label: "Drafts blocked by the guard", count: n.blocked, href: "/app/outreach" },
    { label: "Replies needing your answer", count: n.answers, href: "/app/outreach" },
    { label: "Fit verdicts to confirm", count: n.fits, href: "/app/intake" },
    { label: "Lessons to accept or reject", count: n.lessons, href: "/app/lessons" },
    { label: "Possible duplicate firms", count: n.merges, href: "/app/firms/merges" },
  ].filter((x) => x.count > 0);
}

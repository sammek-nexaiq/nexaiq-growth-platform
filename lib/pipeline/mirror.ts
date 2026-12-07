import "server-only";
import type postgres from "postgres";
import type { Tabs } from "../connectors/sheets";

/** Rows for the nightly Sheet mirror (BUILD_PACK §4.5): one tab for the pipeline, one for intakes. */
export async function mirrorTabs(sql: postgres.Sql, tenantId: string): Promise<Tabs> {
  const pipeline = await sql<{ name: string; country: string | null; tier: string | null; score: string | null; stage: string; since: Date; value_usd: string | null; lost_reason: string | null; contact: string | null; sent: number; last_reply: string | null }[]>`
    with latest as (
      select distinct on (firm_id) firm_id, stage, occurred_at, value_usd, lost_reason from pipeline_events
      where tenant_id = ${tenantId} order by firm_id, occurred_at desc, id desc
    ), score as (
      select firm_id, tier, score from firm_scores where run_id = (select max(id) from scoring_runs where tenant_id = ${tenantId})
    )
    select f.name, f.country, s.tier, s.score::text, l.stage, l.occurred_at as since, l.value_usd::text, l.lost_reason,
           (select c.email from outreach_sequences q join contacts c on c.id = q.contact_id where q.firm_id = f.id limit 1) as contact,
           (select count(*)::int from outreach_messages m join outreach_sequences q on q.id = m.sequence_id where q.firm_id = f.id and m.status = 'sent') as sent,
           (select r.label from replies r join outreach_sequences q on q.id = r.sequence_id where q.firm_id = f.id order by r.received_at desc limit 1) as last_reply
    from latest l join firms f on f.id = l.firm_id left join score s on s.firm_id = f.id
    where l.stage <> 'candidate' or s.tier = 'A'
    order by l.occurred_at desc`;
  const intakes = await sql<{ received: Date | null; company: string; contact_name: string; email: string; country: string | null; door: string; status: string; verdict: string | null; confirmed: string | null; missing: number | null; firm: string | null }[]>`
    select i.submitted_at as received, i.company, i.contact_name, i.email, i.country, i.door, i.status, f.verdict, f.confirmed_verdict as confirmed,
           cardinality(s.missing) as missing, fm.name as firm
    from intakes i left join fit_checks f on f.intake_id = i.id left join intake_specs s on s.intake_id = i.id left join firms fm on fm.id = i.firm_id
    where i.tenant_id = ${tenantId} and i.status <> 'uploading' order by i.submitted_at desc nulls last`;
  const iso = (d: Date | null) => (d ? new Date(d).toISOString().slice(0, 16).replace("T", " ") : null);
  return {
    Pipeline: [
      ["Firm", "Country", "Tier", "Score", "Stage", "Since (UTC)", "Value USD", "Lost reason", "Contact", "Emails sent", "Last reply"],
      ...pipeline.map((r) => [r.name, r.country, r.tier, r.score ? Number(r.score) : null, r.stage, iso(r.since), r.value_usd ? Number(r.value_usd) : null, r.lost_reason, r.contact, r.sent, r.last_reply]),
    ],
    Intakes: [
      ["Received (UTC)", "Company", "Contact", "Email", "Country", "Door", "Status", "Verdict", "Confirmed", "Missing items", "Firm"],
      ...intakes.map((r) => [iso(r.received), r.company, r.contact_name, r.email, r.country, r.door, r.status, r.verdict, r.confirmed, r.missing, r.firm]),
    ],
  };
}

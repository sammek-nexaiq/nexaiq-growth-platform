import "server-only";
import { createHash } from "node:crypto";
import type postgres from "postgres";
import type { CallInput, CallResult } from "../ai/call";
import type { Digest } from "../ai/prompts/digest-writer";
import { sendEmail } from "../connectors/email";
import { audit } from "../audit";
import { env } from "../env";
import { METRICS, addDays, baselines, needsYou, weekMetrics, weekStart, type Week } from "./week";

/**
 * Weekly digest (BUILD_PACK §4.5): the last full week vs the week before and
 * the baseline, plus what needs a person. Numbers come from code; the model
 * (when configured) only words them, and its output must not introduce a
 * number that is not in the input. Without a model, code writes the text.
 */
export type DigestDeps = { runWriter?: (input: CallInput) => Promise<CallResult<Digest>> };

const real = (v: unknown): v is string => typeof v === "string" && /@/.test(v) && !/^TO_/.test(v);

function fmt(v: number | null, unit: string): string {
  if (v == null) return "n/a";
  if (unit === "USD") return `$${v.toFixed(2)}`;
  return `${v}${unit === "%" ? "%" : unit === "h" ? " h" : ""}`;
}

export function metricsTable(week: Week, last: Week, base: Partial<Record<string, number>>): string {
  return METRICS.map((m) => `${m.label}: ${fmt(week[m.key], m.unit)} (last week ${fmt(last[m.key], m.unit)}, baseline ${fmt(base[m.key] ?? null, m.unit)})`).join("\n");
}

/** Every number the model writes must already appear in the input. */
export function unsupportedNumbers(text: string, input: string): string[] {
  const allowed = new Set((input.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => n.replace(",", "")));
  return (text.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => n.replace(",", "")).filter((n) => !allowed.has(n));
}

export function codeDigest(week: Week, last: Week, needs: { label: string; count: number }[]): Digest {
  const n = (v: number | null, one: string, many: string) => `${v ?? 0} ${v === 1 ? one : many}`;
  const headline = `${n(week.intakes, "intake", "intakes")}, ${n(week.emails_sent, "email", "emails")} sent, ${n(week.quotes, "quote", "quotes")} last week`;
  const body = `Intakes: ${week.intakes ?? 0} (last week ${last.intakes ?? 0}). Emails sent: ${week.emails_sent ?? 0} (last week ${last.emails_sent ?? 0}). Reply rate: ${fmt(week.reply_rate, "%")}. Quotes: ${week.quotes ?? 0}.`;
  return { headline, body, needs_you: needs.slice(0, 3).map((n) => `${n.count} ${n.label.toLowerCase()}`) };
}

export async function writeDigest(sql: postgres.Sql, tenantId: string, now: Date, deps: DigestDeps): Promise<{ status: "sent" | "no_recipients" | "already_sent"; recipients: number; source: "ai" | "code"; digest: Digest | null }> {
  const weekKey = addDays(weekStart(now), -7).toISOString();
  const [done] = await sql`select 1 from audit_log where tenant_id = ${tenantId} and action = 'digest.sent' and detail->>'week' = ${weekKey} limit 1`;
  if (done) return { status: "already_sent", recipients: 0, source: "code", digest: null };
  const [t] = await sql<{ name: string; config: { name?: string } }[]>`select name, config from tenants where id = ${tenantId}`;
  if (!t) throw new Error(`tenant ${tenantId} not found`);
  const from = addDays(weekStart(now), -7); // last full week
  const week = await weekMetrics(sql, tenantId, from);
  const last = await weekMetrics(sql, tenantId, addDays(from, -7));
  const base = await baselines(sql, tenantId);
  const needs = await needsYou(sql, tenantId);
  const table = metricsTable(week, last, base);
  const needsText = needs.map((n) => `${n.count} ${n.label}`).join("\n") || "Nothing waiting.";

  let digest = codeDigest(week, last, needs);
  let source: "ai" | "code" = "code";
  if (deps.runWriter) {
    const input = `Week from ${from.toISOString().slice(0, 10)}\n\nMetrics:\n${table}\n\nWaiting for the reader:\n${needsText}`;
    const res = await deps.runWriter({ tenantId, messages: [{ role: "user", content: input }], ref: { table: "tenants", id: tenantId } });
    if (res.ok) {
      const bad = unsupportedNumbers(`${res.data.headline} ${res.data.body} ${res.data.needs_you.join(" ")}`, input);
      if (bad.length === 0) {
        digest = res.data;
        source = "ai";
      } else {
        console.log(JSON.stringify({ t: new Date().toISOString(), msg: "digest: model introduced numbers, using code text", bad }));
      }
    }
  }

  const to = (
    await sql<{ email: string }[]>`
      select distinct u.email from memberships m join auth.users u on u.id = m.user_id
      where m.tenant_id = ${tenantId} and m.role = 'client_admin'`
  ).map((r) => r.email);
  if (real(env().OPERATOR_EMAIL) && !to.includes(env().OPERATOR_EMAIL!)) to.push(env().OPERATOR_EMAIL!);
  const company = t.config.name ?? t.name;
  const app = (env().NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");
  const text = [
    digest.body,
    digest.needs_you.length ? `\nNeeds you:\n${digest.needs_you.map((n) => `- ${n}`).join("\n")}` : "",
    `\nThe numbers:\n${table}`,
    `\nOpen the dashboard: ${app}/app`,
  ].join("\n");
  // One audit row per recipient (address hashed), so a retry after a failed send skips who already has it.
  const already = new Set(
    (await sql<{ h: string }[]>`select detail->>'to' h from audit_log where tenant_id = ${tenantId} and action = 'digest.mail' and detail->>'week' = ${weekKey}`).map((r) => r.h),
  );
  for (const addr of to.filter(real)) {
    const h = createHash("sha256").update(addr.toLowerCase()).digest("hex").slice(0, 16);
    if (already.has(h)) continue;
    const r = await sendEmail({ to: addr, subject: `${company} weekly: ${digest.headline}`, text });
    if (!r.ok) throw new Error(`digest email: ${r.error}`);
    await audit(sql, { tenantId, action: "digest.mail", entity: "tenants", entityId: tenantId, detail: { week: weekKey, to: h } });
  }
  const sent = to.filter(real).length;
  await audit(sql, { tenantId, action: "digest.sent", entity: "tenants", entityId: tenantId, detail: { week: weekKey, recipients: sent, source } });
  return { status: sent ? "sent" : "no_recipients", recipients: sent, source, digest };
}

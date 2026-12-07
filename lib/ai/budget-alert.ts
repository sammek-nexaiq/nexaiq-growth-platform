import "server-only";
import type postgres from "postgres";
import { audit } from "../audit";
import { sendEmail } from "../connectors/email";
import { env } from "../env";
import { tenantConfigSchema } from "../tenant/config";
import { monthSpendUsd } from "./index";

/**
 * Budget guard alert (BUILD_PACK §5): at 80 % of the tenant's monthly AI cap,
 * email the tenant's admins and the operator once per month. At 100 % the
 * runner defers AI jobs (see withinBudget).
 */
export const ALERT_SHARE = 0.8;
const real = (v: unknown): v is string => typeof v === "string" && /@/.test(v) && !/^TO_/.test(v);

export async function checkBudgetAlert(sql: postgres.Sql, tenantId: string, now = new Date()): Promise<"below" | "already_alerted" | "alerted"> {
  const [t] = await sql<{ name: string; config: unknown }[]>`select name, config from tenants where id = ${tenantId}`;
  if (!t) return "below";
  const cap = tenantConfigSchema.safeParse(t.config).data?.budget.monthly_ai_usd_cap ?? 50;
  const spend = await monthSpendUsd(sql, tenantId);
  if (spend < ALERT_SHARE * cap) return "below";
  const month = now.toISOString().slice(0, 7);
  const [done] = await sql`select 1 from audit_log where tenant_id = ${tenantId} and action = 'budget.alert' and detail->>'month' = ${month} limit 1`;
  if (done) return "already_alerted";
  // Record first so a failing email never turns into one alert per job.
  await audit(sql, { tenantId, action: "budget.alert", entity: "tenants", entityId: tenantId, detail: { month, spend_usd: Math.round(spend * 100) / 100, cap_usd: cap } });
  const to = (
    await sql<{ email: string }[]>`select distinct u.email from memberships m join auth.users u on u.id = m.user_id where m.tenant_id = ${tenantId} and m.role = 'client_admin'`
  ).map((r) => r.email);
  if (real(env().OPERATOR_EMAIL) && !to.includes(env().OPERATOR_EMAIL!)) to.push(env().OPERATOR_EMAIL!);
  const pct = Math.round((100 * spend) / cap);
  for (const addr of to.filter(real)) {
    const r = await sendEmail({
      to: addr,
      subject: `${t.name}: AI spend at ${pct}% of this month's cap`,
      text: `AI spend this month is $${spend.toFixed(2)} of the $${cap} cap (${pct}%). At 100% the platform pauses AI jobs until next month or until the cap is raised in Settings.`,
    });
    if (!r.ok) console.log(JSON.stringify({ t: new Date().toISOString(), msg: "budget alert email failed", error: r.error }));
  }
  return "alerted";
}

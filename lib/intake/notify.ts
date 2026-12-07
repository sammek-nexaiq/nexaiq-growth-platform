import "server-only";
import type postgres from "postgres";
import { sendEmail } from "../connectors/email";
import { env } from "../env";

/**
 * Intake emails (BUILD_PACK §4.3), via Resend, code-written (no model):
 * a confirmation to the buyer with the stated response time, and a
 * notification to the tenant's sales inbox. Each is sent once.
 */
const real = (v: unknown): v is string => typeof v === "string" && /@/.test(v) && !/^TO_/.test(v);

export async function notifyIntake(sql: postgres.Sql, intakeId: string): Promise<{ buyer: string; sales: string }> {
  const [i] = await sql<{ id: string; tenant_id: string; door: string; contact_name: string; company: string; email: string; buyer_confirmed_at: Date | null; sales_notified_at: Date | null; tenant_name: string; config: { name?: string; intake?: { response_time_text?: string; notify?: string[] } } }[]>`
    select i.id, i.tenant_id, i.door, i.contact_name, i.company, i.email, i.buyer_confirmed_at, i.sales_notified_at, t.name as tenant_name, t.config
    from intakes i join tenants t on t.id = i.tenant_id where i.id = ${intakeId}`;
  if (!i) throw new Error(`intake ${intakeId} not found`);
  const company = i.config.name ?? i.tenant_name;
  const rt = i.config.intake?.response_time_text && !/^TO_/.test(i.config.intake.response_time_text) ? i.config.intake.response_time_text : "within 2 working days";
  const app = (env().NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");
  let buyer = "already sent";
  let sales = "already sent";

  if (!i.buyer_confirmed_at) {
    const r = await sendEmail({
      to: i.email,
      subject: `We received your request – ${company}`,
      text: `Hello ${i.contact_name},\n\nThank you for your request to ${company}. Our team will review it and reply ${rt}.\n\nReference: ${i.id.slice(0, 8)}\n\n${company}`,
    });
    if (!r.ok) throw new Error(`buyer confirmation: ${r.error}`);
    await sql`update intakes set buyer_confirmed_at = now() where id = ${i.id}`;
    buyer = "sent";
  }
  if (!i.sales_notified_at) {
    const to = (i.config.intake?.notify ?? []).filter(real);
    if (!to.length && real(env().OPERATOR_EMAIL)) to.push(env().OPERATOR_EMAIL!);
    for (const addr of to) {
      const r = await sendEmail({
        to: addr,
        subject: `New ${i.door === "design" ? "design" : "range"} request: ${i.company}`,
        text: `${i.contact_name} at ${i.company} sent a ${i.door === "design" ? "design" : "range"} request.\n\nOpen it: ${app}/app/intake/${i.id}`,
      });
      if (!r.ok) throw new Error(`sales notification: ${r.error}`);
    }
    await sql`update intakes set sales_notified_at = now() where id = ${i.id}`;
    sales = to.length ? `sent to ${to.length}` : "no sales inbox configured";
  }
  return { buyer, sales };
}

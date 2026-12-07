"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/app/_lib/session";
import { audit } from "@/lib/audit";
import { can } from "@/lib/auth/roles";
import { sql } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";

/**
 * MediTEC confirms or overrides the fit verdict (BUILD_PACK §4.4). Confirm
 * queues the guarded Gmail draft reply; an override needs a reason and
 * becomes a proposed capability lesson.
 */
export async function decideFit(formData: FormData): Promise<void> {
  const user = await requireUser();
  const intakeId = z.string().uuid().parse(formData.get("intake_id"));
  const action = z.enum(["confirm", "override"]).parse(formData.get("action"));
  const db = sql();
  const [f] = await db<{ id: string; tenant_id: string; verdict: string; firm_id: string | null }[]>`
    select f.id, f.tenant_id, f.verdict, i.firm_id from fit_checks f join intakes i on i.id = f.intake_id where f.intake_id = ${intakeId}`;
  if (!f) throw new Error("no fit check");
  if (!can(user.memberships, f.tenant_id, "client_approver")) throw new Error("forbidden");

  const verdict = action === "confirm" ? f.verdict : z.enum(["fit", "partial", "no_fit"]).parse(formData.get("verdict"));
  const reason = action === "override" ? z.string().trim().min(3, "a reason is required").max(500).parse(formData.get("reason")) : null;
  await db.begin(async (tx) => {
    await tx`update fit_checks set confirmed_verdict = ${verdict}, override_reason = ${reason}, confirmed_by = ${user.id}, confirmed_at = now() where id = ${f.id}`;
    await tx`update intakes set status = 'confirmed' where id = ${intakeId}`;
    if (f.firm_id && verdict !== "no_fit") {
      await tx`insert into pipeline_events (tenant_id, firm_id, stage, note, actor) values (${f.tenant_id}, ${f.firm_id}, 'fit_confirmed', ${verdict}, ${user.id})`;
    }
    if (reason && verdict !== f.verdict) {
      await tx`insert into lessons (tenant_id, kind, text, evidence) values (${f.tenant_id}, 'capability',
               ${`Fit verdict changed from ${f.verdict} to ${verdict}: ${reason}`}, ${tx.json({ intake_id: intakeId, from: f.verdict, to: verdict, reason })})`;
    }
  });
  if (action === "confirm") await enqueue(db, { type: "intake-reply", tenantId: f.tenant_id, payload: { intake_id: intakeId }, idempotencyKey: `intake-reply:${intakeId}` });
  await audit(db, { tenantId: f.tenant_id, actor: user.id, actorKind: "user", action: `fit.${action}`, entity: "intakes", entityId: intakeId, detail: { verdict, reason } });
  revalidatePath(`/app/intake/${intakeId}`);
}

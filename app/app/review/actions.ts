"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/app/_lib/session";
import { audit } from "@/lib/audit";
import { isOperator } from "@/lib/auth/roles";
import { sql } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";

/**
 * Operator review of a Tier A firm (BUILD_PACK §4.1). Only `good` firms are
 * eligible for outreach; `good` also enqueues the first outreach draft.
 */
export async function reviewFirm(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!isOperator(user.memberships)) throw new Error("forbidden");
  const firmId = z.string().uuid().parse(formData.get("firm_id"));
  const decision = z.enum(["good", "wrong_fit", "bad_data"]).parse(formData.get("decision"));
  const reason = z.string().trim().max(300).optional().parse(formData.get("reason") || undefined);
  if (decision === "wrong_fit" && !reason) throw new Error("a reason is required for wrong fit");

  const db = sql();
  const [firm] = await db<{ tenant_id: string }[]>`select tenant_id from firms where id = ${firmId}`;
  if (!firm) throw new Error("unknown firm");
  await db.begin(async (tx) => {
    await tx`insert into review_decisions (tenant_id, firm_id, decision, reason, decided_by) values (${firm.tenant_id}, ${firmId}, ${decision}, ${reason ?? null}, ${user.id})`;
    if (decision === "good") {
      await tx`insert into pipeline_events (tenant_id, firm_id, stage, note, actor) values (${firm.tenant_id}, ${firmId}, 'approved', 'review: good', ${user.id})`;
    }
  });
  if (decision === "good") {
    await enqueue(db, { type: "outreach-start", tenantId: firm.tenant_id, payload: { firm_id: firmId }, idempotencyKey: `outreach-start:${firmId}` });
  }
  await audit(db, { tenantId: firm.tenant_id, actor: user.id, actorKind: "user", action: `review.${decision}`, entity: "firms", entityId: firmId, detail: { reason: reason ?? null } });
  revalidatePath("/app/review");
}

/** Weekly spot-check of a random verified claim: correct or wrong. */
export async function checkClaim(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!isOperator(user.memberships)) throw new Error("forbidden");
  const id = z.coerce.number().int().positive().parse(formData.get("claim_id"));
  const result = z.enum(["correct", "wrong"]).parse(formData.get("result"));
  const db = sql();
  const [c] = await db<{ tenant_id: string }[]>`
    update research_claims set checked_by = ${user.id}, check_result = ${result} where id = ${id} returning tenant_id`;
  if (c) await audit(db, { tenantId: c.tenant_id, actor: user.id, actorKind: "user", action: `claim.spot_check.${result}`, entity: "research_claims", entityId: String(id) });
  revalidatePath("/app/review");
}

"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/app/_lib/session";
import { audit } from "@/lib/audit";
import { isOperator } from "@/lib/auth/roles";
import { sql } from "@/lib/db";
import { mergeFirms } from "@/lib/discovery/resolve";

/** Operator decides a near-duplicate pair. Code never merges 0.6–0.85 pairs on its own. */
export async function decideMerge(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!isOperator(user.memberships)) throw new Error("forbidden");
  const id = z.coerce.number().int().positive().parse(formData.get("id"));
  const decision = z.enum(["merge", "keep_separate"]).parse(formData.get("decision"));
  const db = sql();
  const [r] = await db<{ tenant_id: string; firm_a: string; firm_b: string }[]>`
    update firm_merge_review set decision = ${decision}, decided_by = ${user.id}, decided_at = now()
    where id = ${id} and decision is null returning tenant_id, firm_a, firm_b`;
  if (!r) return;
  if (decision === "merge") {
    const counts = await db<{ id: string; n: number }[]>`
      select f.id, (select count(*) from firm_product_codes p where p.firm_id = f.id)::int n from firms f where f.id in (${r.firm_a}, ${r.firm_b})`;
    const [keep, drop] = counts.sort((a, b) => b.n - a.n);
    await mergeFirms(db, r.tenant_id, keep.id, drop.id);
  }
  await audit(db, { tenantId: r.tenant_id, actor: user.id, actorKind: "user", action: `firm.merge_review.${decision}`, entity: "firm_merge_review", entityId: String(id) });
  revalidatePath("/app/firms/merges");
}

"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { activeTenant } from "@/app/_lib/tenant";
import { requireUser } from "@/app/_lib/session";
import { audit } from "@/lib/audit";
import { can } from "@/lib/auth/roles";
import { sql } from "@/lib/db";

/** Accept or reject a proposed lesson. Only accepted tone/content lessons reach the writer prompt. */
export async function decideLesson(formData: FormData): Promise<void> {
  const user = await requireUser();
  const tenant = await activeTenant(user);
  if (!tenant || !can(user.memberships, tenant.id, "client_approver")) throw new Error("forbidden");
  const id = z.string().uuid().parse(formData.get("id"));
  const status = z.enum(["accepted", "rejected"]).parse(formData.get("status"));
  const r = await sql()`update lessons set status = ${status}, decided_by = ${user.id}, decided_at = now()
                        where id = ${id} and tenant_id = ${tenant.id} and status = 'proposed' returning kind, text`;
  if (!r.length) throw new Error("unknown or already decided lesson");
  await audit(sql(), { tenantId: tenant.id, actor: user.id, actorKind: "user", action: `lesson.${status}`, entity: "lessons", entityId: id, detail: { kind: r[0].kind, text: r[0].text } });
  revalidatePath("/app/lessons");
}

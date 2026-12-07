"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { activeTenant } from "@/app/_lib/tenant";
import { requireUser } from "@/app/_lib/session";
import { audit } from "@/lib/audit";
import { can } from "@/lib/auth/roles";
import { sql } from "@/lib/db";

/** Interested / Not for us on a radar card (client approver and up). */
export async function decideRadar(formData: FormData): Promise<void> {
  const user = await requireUser();
  const tenant = await activeTenant(user);
  if (!tenant || !can(user.memberships, tenant.id, "client_approver")) throw new Error("forbidden");
  const id = z.string().uuid().parse(formData.get("id"));
  const decision = z.enum(["interested", "not_for_us"]).parse(formData.get("decision"));
  const r = await sql()`update radar_items set decision = ${decision}, decided_by = ${user.id}, decided_at = now()
                        where id = ${id} and tenant_id = ${tenant.id} returning id`;
  if (!r.length) throw new Error("unknown card");
  await audit(sql(), { tenantId: tenant.id, actor: user.id, actorKind: "user", action: `radar.${decision}`, entity: "radar_items", entityId: id });
  revalidatePath("/app/radar");
}

"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { activeTenant } from "@/app/_lib/tenant";
import { requireUser } from "@/app/_lib/session";
import { audit } from "@/lib/audit";
import { can } from "@/lib/auth/roles";
import { sql } from "@/lib/db";
import { setStage, setStageInput } from "@/lib/pipeline/set-stage";

/** Quote, sample, validation, order or lost (+ reason), set by MediTEC in one click. */
export async function moveFirm(formData: FormData): Promise<void> {
  const user = await requireUser();
  const tenant = await activeTenant(user);
  if (!tenant || !can(user.memberships, tenant.id, "client_approver")) throw new Error("forbidden");
  const parsed = setStageInput.safeParse(Object.fromEntries([...formData.entries()].filter(([, v]) => v !== "")));
  if (!parsed.success) redirect(`/app/pipeline?error=${encodeURIComponent(parsed.error.issues[0]?.message ?? "invalid")}`);
  const input = parsed.data;
  await setStage(sql(), tenant.id, user.id, input);
  await audit(sql(), { tenantId: tenant.id, actor: user.id, actorKind: "user", action: `pipeline.${input.stage}`, entity: "firms", entityId: input.firm_id, detail: { value_usd: input.value_usd, lost_reason: input.lost_reason ?? null } });
  revalidatePath("/app/pipeline");
  redirect("/app/pipeline");
}

"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { activeTenant } from "@/app/_lib/tenant";
import { requireUser } from "@/app/_lib/session";
import { audit } from "@/lib/audit";
import { can } from "@/lib/auth/roles";
import { sql } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { checkConfig } from "@/lib/tenant/settings";

async function adminTenant() {
  const user = await requireUser();
  const tenant = await activeTenant(user);
  if (!tenant || !can(user.memberships, tenant.id, "client_admin")) throw new Error("forbidden");
  return { user, tenant };
}

/** Kill switch: "Pause all outreach" stops drafting and follow-ups at once; logged. */
export async function setOutreachPaused(formData: FormData): Promise<void> {
  const { user, tenant } = await adminTenant();
  const paused = z.enum(["true", "false"]).parse(formData.get("paused")) === "true";
  await sql()`update tenants set outreach_paused = ${paused} where id = ${tenant.id}`;
  await audit(sql(), { tenantId: tenant.id, actor: user.id, actorKind: "user", action: paused ? "outreach.paused" : "outreach.resumed", entity: "tenants", entityId: tenant.id });
  revalidatePath("/app", "layout");
}

/** Save the tenant config; capability codes are reseeded by the worker. */
export async function saveConfig(formData: FormData): Promise<void> {
  const { user, tenant } = await adminTenant();
  const raw = z.string().parse(formData.get("config"));
  const [cur] = await sql()<{ config: Record<string, unknown> }[]>`select config from tenants where id = ${tenant.id}`;
  const res = checkConfig(raw, cur.config);
  if (!res.ok) redirect(`/app/settings?error=${encodeURIComponent(res.error)}`);
  if (res.changed.length === 0) redirect("/app/settings?saved=none");
  await sql()`update tenants set config = ${sql().json(res.config as never)}, name = ${String(res.config.name)} where id = ${tenant.id}`;
  await audit(sql(), { tenantId: tenant.id, actor: user.id, actorKind: "user", action: "config.saved", entity: "tenants", entityId: tenant.id, detail: { changed: res.changed } });
  const hash = createHash("sha256").update(raw).digest("hex").slice(0, 16);
  await enqueue(sql(), { type: "config-reseed", tenantId: tenant.id, payload: {}, idempotencyKey: `config-reseed:${tenant.id}:${hash}` });
  revalidatePath("/app", "layout");
  redirect(`/app/settings?saved=${encodeURIComponent(res.changed.join(","))}`);
}

"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/app/_lib/session";
import { audit } from "@/lib/audit";
import { isOperator } from "@/lib/auth/roles";
import { sql } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";

const domainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .transform((d) => d.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, ""))
  .pipe(z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/, "not a domain"));

/** Operator sets a firm's website (FDA data rarely has one) and queues research for it. */
export async function setFirmDomain(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!isOperator(user.memberships)) throw new Error("forbidden");
  const firmId = z.string().uuid().parse(formData.get("firm_id"));
  const domain = domainSchema.parse(formData.get("domain"));
  const db = sql();
  const [f] = await db<{ tenant_id: string }[]>`update firms set domain = ${domain} where id = ${firmId} returning tenant_id`;
  if (!f) throw new Error("unknown firm");
  await enqueue(db, { type: "research-firm", tenantId: f.tenant_id, payload: { firm_id: firmId }, idempotencyKey: `research-firm:${firmId}:manual:${Date.now()}`, maxAttempts: 3 });
  await audit(db, { tenantId: f.tenant_id, actor: user.id, actorKind: "user", action: "firm.domain.set", entity: "firms", entityId: firmId, detail: { domain } });
  revalidatePath(`/app/firms/${firmId}`);
}

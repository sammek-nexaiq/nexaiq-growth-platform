"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/app/_lib/session";
import { audit } from "@/lib/audit";
import { isOperator } from "@/lib/auth/roles";
import { sql } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";

/**
 * Phase 0 check: the web app only enqueues; the Railway worker runs the job.
 * Operator only. Writes with the direct DB connection after the role check in code.
 */
export async function enqueueTestJob(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!isOperator(user.memberships)) throw new Error("forbidden");

  const tenantId = z.string().uuid().parse(formData.get("tenant_id"));
  const db = sql();
  const [tenant] = await db<{ slug: string }[]>`select slug from tenants where id = ${tenantId}`;
  if (!tenant) throw new Error("unknown tenant");

  const id = await enqueue(db, {
    type: "noop",
    tenantId,
    payload: { note: "dummy job from /app", requested_by: user.id },
    idempotencyKey: `noop:${tenant.slug}:${randomUUID()}`,
    maxAttempts: 3,
  });
  await audit(db, { tenantId, actor: user.id, actorKind: "user", action: "job.enqueued", entity: "jobs", entityId: id ?? undefined });
  revalidatePath("/app");
}

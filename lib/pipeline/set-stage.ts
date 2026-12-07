import "server-only";
import type postgres from "postgres";
import { z } from "zod";
import { LOST_REASONS, MANUAL_STAGES } from "./stages";

export const setStageInput = z
  .object({
    firm_id: z.string().uuid(),
    stage: z.enum(MANUAL_STAGES),
    value_usd: z.union([z.literal(""), z.coerce.number().nonnegative().max(1e10)]).optional().transform((v) => (v === "" || v === undefined ? null : v)),
    lost_reason: z.enum(LOST_REASONS).optional(),
    note: z.string().trim().max(300).optional(),
  })
  .refine((v) => v.stage !== "lost" || !!v.lost_reason, { message: "a lost reason is required", path: ["lost_reason"] });

/** A person moves a firm to a manual stage. Value is whatever they type; nothing is computed. */
export async function setStage(sql: postgres.Sql, tenantId: string, actor: string, input: z.infer<typeof setStageInput>): Promise<void> {
  const [f] = await sql`select 1 from firms where id = ${input.firm_id} and tenant_id = ${tenantId}`;
  if (!f) throw new Error("unknown firm");
  await sql`insert into pipeline_events (tenant_id, firm_id, stage, value_usd, lost_reason, note, actor)
            values (${tenantId}, ${input.firm_id}, ${input.stage}, ${input.value_usd}, ${input.stage === "lost" ? input.lost_reason! : null}, ${input.note ?? null}, ${actor})`;
}

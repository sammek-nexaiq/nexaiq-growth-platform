import "server-only";
import type postgres from "postgres";

export type AuditEntry = {
  tenantId: string | null;
  actor?: string | null;
  actorKind?: "user" | "system" | "agent";
  action: string;
  entity?: string;
  entityId?: string;
  detail?: Record<string, unknown>;
};

export async function audit(sql: postgres.Sql, e: AuditEntry): Promise<void> {
  await sql`
    insert into audit_log (tenant_id, actor, actor_kind, action, entity, entity_id, detail)
    values (${e.tenantId}, ${e.actor ?? null}, ${e.actorKind ?? "system"}, ${e.action},
            ${e.entity ?? null}, ${e.entityId ?? null}, ${e.detail ? sql.json(e.detail as postgres.JSONValue) : null})`;
}

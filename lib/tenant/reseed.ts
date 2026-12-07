import "server-only";
import type postgres from "postgres";
import { realProductCodes, tenantConfigSchema } from "./config";

/** After a settings save: capability codes follow config (same rule as `pnpm db:seed`). */
export async function reseedCapabilityCodes(sql: postgres.Sql, tenantId: string): Promise<{ codes: number }> {
  const [t] = await sql<{ config: unknown }[]>`select config from tenants where id = ${tenantId}`;
  if (!t) throw new Error(`tenant ${tenantId} not found`);
  const codes = realProductCodes(tenantConfigSchema.parse(t.config));
  await sql.begin(async (tx) => {
    await tx`delete from capability_codes where tenant_id = ${tenantId} and not (product_code = any(${codes.map((c) => c.product_code)}::text[]))`;
    for (const c of codes) {
      await tx`insert into capability_codes (tenant_id, product_code, strength, label) values (${tenantId}, ${c.product_code}, ${c.strength}, ${c.label})
               on conflict (tenant_id, product_code) do update set strength = excluded.strength, label = excluded.label`;
    }
  });
  return { codes: codes.length };
}

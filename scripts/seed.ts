/**
 * Seed (idempotent): tenant from config/<slug>.tenant.json, scoring weights v1,
 * capability codes, and the operator user + membership.
 *
 *   OPERATOR_EMAIL=you@example.com pnpm db:seed [config/meditec.tenant.json]
 *
 * Needs DATABASE_URL; creating the operator user also needs
 * NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import type postgres from "postgres";
import { closeDb, sql } from "@/lib/db";
import { realProductCodes, tenantConfigSchema } from "@/lib/tenant/config";

const file = process.argv[2] ?? "config/meditec.tenant.json";

async function seedTenant(db: postgres.Sql) {
  const cfg = tenantConfigSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  const raw = JSON.parse(readFileSync(file, "utf8")) as postgres.JSONValue;

  const [tenant] = await db<{ id: string }[]>`
    insert into tenants (slug, name, config) values (${cfg.slug}, ${cfg.name}, ${db.json(raw)})
    on conflict (slug) do update set name = excluded.name, config = excluded.config
    returning id`;

  await db`
    insert into scoring_weights (tenant_id, version, weights)
    values (${tenant.id}, 1, ${db.json(cfg.scoring.weights_v1)})
    on conflict (tenant_id, version) do nothing`;

  const codes = realProductCodes(cfg);
  await db.begin(async (tx) => {
    await tx`delete from capability_codes where tenant_id = ${tenant.id}
             and not (product_code = any(${codes.map((c) => c.product_code)}::text[]))`;
    for (const c of codes) {
      await tx`
        insert into capability_codes (tenant_id, product_code, strength, label)
        values (${tenant.id}, ${c.product_code}, ${c.strength}, ${c.label})
        on conflict (tenant_id, product_code) do update set strength = excluded.strength, label = excluded.label`;
    }
  });

  const skipped = cfg.capabilities.product_codes.length - codes.length;
  console.log(`tenant ${cfg.slug} (${tenant.id}): weights v1, ${codes.length} capability codes` +
    (skipped ? `, ${skipped} placeholder code(s) skipped` : ""));
}

async function seedOperator(db: postgres.Sql) {
  const email = process.env.OPERATOR_EMAIL?.trim().toLowerCase();
  if (!email) {
    console.log("OPERATOR_EMAIL not set: operator membership skipped");
    return;
  }
  let [user] = await db<{ id: string }[]>`select id from auth.users where lower(email) = ${email}`;
  if (!user) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error("Creating the operator needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
    const admin = createClient(url, key, { auth: { persistSession: false } });
    const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
    if (error) throw error;
    user = { id: data.user.id };
  }
  await db`insert into memberships (user_id, tenant_id, role) values (${user.id}, null, 'operator') on conflict do nothing`;
  console.log("operator membership ensured");
}

try {
  const db = sql();
  await seedTenant(db);
  await seedOperator(db);
} finally {
  await closeDb();
}

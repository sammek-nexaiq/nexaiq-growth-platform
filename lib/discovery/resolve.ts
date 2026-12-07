import "server-only";
import type postgres from "postgres";
import { domainFromEmail, establishmentTags, normalizeName, registrationActive } from "./normalize";

/**
 * Phase 2 firm resolution (BUILD_PACK §4.1): one firm per company from the
 * newest registration loads. Keys in order: owner/operator number → FEI →
 * pg_trgm similarity ≥ 0.85 on the normalised name within the same country
 * (auto-merge). 0.6–0.85 goes to firm_merge_review, never merged by code.
 */
export const AUTO_MERGE = 0.85;
export const REVIEW_MIN = 0.6;

type RegRow = {
  owner: string; oname: string | null; rname: string | null; country: string | null; state: string | null;
  city: string | null; fei: string | null; regno: string | null; status: string | null; exp: string | null; types: string[];
};

export type ResolveResult = { firms: number; created: number; codes: number; brands: number; merged: number; review: number };

function mode<T>(xs: T[]): T | null {
  const m = new Map<T, number>();
  for (const x of xs) if (x != null && x !== "") m.set(x, (m.get(x) ?? 0) + 1);
  let best: T | null = null, n = 0;
  for (const [k, v] of m) if (v > n) [best, n] = [k, v];
  return best;
}

async function latestLoads(sql: postgres.Sql, tenantId: string) {
  const rows = await sql<{ id: string; source: string; owners: boolean }[]>`
    select distinct on (source, query like 'owners:%') id, source, query like 'owners:%' as owners
    from fda_loads where tenant_id = ${tenantId} and finished_at is not null
    order by source, query like 'owners:%', id desc`;
  return {
    registration: rows.filter((r) => r.source === "registrationlisting").map((r) => r.id),
    udi: rows.find((r) => r.source === "udi")?.id ?? null,
    k510: rows.find((r) => r.source === "510k")?.id ?? null,
  };
}

/** Merge `from` into `into`: move codes, brands, identifiers; mark `from` merged. */
export async function mergeFirms(sql: postgres.Sql, tenantId: string, into: string, from: string): Promise<void> {
  if (into === from) return;
  await sql.begin(async (tx) => {
    await tx`insert into firm_product_codes (tenant_id, firm_id, product_code, first_listed, source)
             select tenant_id, ${into}, product_code, first_listed, source from firm_product_codes where firm_id = ${from}
             on conflict (tenant_id, firm_id, product_code) do update
               set first_listed = least(firm_product_codes.first_listed, excluded.first_listed)`;
    await tx`delete from firm_product_codes where firm_id = ${from}`;
    await tx`insert into firm_brands (tenant_id, firm_id, brand) select tenant_id, ${into}, brand from firm_brands where firm_id = ${from}
             on conflict do nothing`;
    await tx`delete from firm_brands where firm_id = ${from}`;
    await tx`update firm_identifiers set firm_id = ${into} where firm_id = ${from}`;
    await tx`update firms set merged_into = ${into}, active = false where id = ${from} and tenant_id = ${tenantId}`;
    await tx`update firms set merged_into = ${into} where merged_into = ${from}`;
    await tx`update firms t set establishment_types = (
               select array(select distinct unnest(t.establishment_types || f.establishment_types) order by 1)
               from firms f where f.id = ${from}) where t.id = ${into}`;
  });
}

export async function resolveFirms(sql: postgres.Sql, tenantId: string): Promise<ResolveResult> {
  const loads = await latestLoads(sql, tenantId);
  if (loads.registration.length === 0) throw new Error("no registration load yet: run fda-ingest first");

  // Registrations, one row per establishment, with their type strings.
  const regs = await sql<RegRow[]>`
    with x as (select record r from raw_fda_registration where load_id = any(${loads.registration}::bigint[]))
    select r->'registration'->'owner_operator'->>'owner_operator_number' owner,
           max(r->'registration'->'owner_operator'->>'firm_name') oname,
           max(r->'registration'->>'name') rname,
           max(r->'registration'->>'iso_country_code') country, max(r->'registration'->>'state_code') state,
           max(r->'registration'->>'city') city, r->'registration'->>'fei_number' fei,
           max(r->'registration'->>'registration_number') regno, max(r->'registration'->>'status_code') status,
           max(r->'registration'->>'reg_expiry_date_year') exp,
           coalesce(array_agg(distinct et) filter (where et is not null), '{}') types
    from x left join lateral jsonb_array_elements_text(coalesce(r->'establishment_type','[]'::jsonb)) et on true
    where r->'registration'->'owner_operator'->>'owner_operator_number' is not null
    group by 1, r->'registration'->>'fei_number'`;

  const byOwner = new Map<string, RegRow[]>();
  for (const r of regs) byOwner.set(r.owner, [...(byOwner.get(r.owner) ?? []), r]);

  // Existing firms: owner number → id (following merges); FEI → id.
  const existing = await sql<{ id: string; owner_operator_number: string | null; merged_into: string | null }[]>`
    select id, owner_operator_number, merged_into from firms where tenant_id = ${tenantId}`;
  const ownerToFirm = new Map(existing.filter((f) => f.owner_operator_number).map((f) => [f.owner_operator_number!, f.merged_into ?? f.id]));
  const feiToFirm = new Map(
    (await sql<{ value: string; firm_id: string }[]>`select value, firm_id from firm_identifiers where tenant_id = ${tenantId} and kind = 'fei'`).map(
      (r) => [r.value, r.firm_id],
    ),
  );

  let created = 0;
  const touched = new Set<string>();
  for (const [owner, rs] of byOwner) {
    const name = rs.find((r) => r.oname)?.oname ?? rs[0].rname ?? owner;
    const types = establishmentTags(rs.flatMap((r) => r.types));
    const active = rs.some((r) => registrationActive(r.status, r.exp));
    const country = mode(rs.map((r) => r.country));
    const home = rs.find((r) => r.country === country) ?? rs[0];
    let firmId = ownerToFirm.get(owner) ?? rs.map((r) => (r.fei ? feiToFirm.get(r.fei) : undefined)).find(Boolean);
    if (firmId) {
      await sql`update firms set name = ${name}, name_norm = ${normalizeName(name)}, country = ${country}, state = ${home.state},
                  city = ${home.city}, establishment_types = ${types}, active = ${active} and merged_into is null, last_seen = now()
                where id = ${firmId} and owner_operator_number = ${owner}`;
      await sql`update firms set last_seen = now() where id = ${firmId}`;
    } else {
      const [f] = await sql<{ id: string; inserted: boolean }[]>`
        insert into firms (tenant_id, name, name_norm, country, state, city, owner_operator_number, establishment_types, active)
        values (${tenantId}, ${name}, ${normalizeName(name)}, ${country}, ${home.state}, ${home.city}, ${owner}, ${types}, ${active})
        on conflict (tenant_id, owner_operator_number) do update set last_seen = now()
        returning id, (xmax = 0) as inserted`;
      firmId = f.id;
      if (f.inserted) created++;
      ownerToFirm.set(owner, firmId);
    }
    touched.add(firmId);
    for (const r of rs) {
      if (r.fei) {
        await sql`insert into firm_identifiers (tenant_id, firm_id, kind, value) values (${tenantId}, ${firmId}, 'fei', ${r.fei})
                  on conflict (tenant_id, kind, value) do nothing`;
        feiToFirm.set(r.fei, firmId);
      }
      if (r.regno) {
        await sql`insert into firm_identifiers (tenant_id, firm_id, kind, value) values (${tenantId}, ${firmId}, 'registration', ${r.regno})
                  on conflict (tenant_id, kind, value) do nothing`;
      }
    }
  }

  // Product codes: every code each owner lists, with its first listing date.
  const codes = await sql<{ owner: string; code: string; first: Date | null }[]>`
    with x as (select record r from raw_fda_registration where load_id = any(${loads.registration}::bigint[]))
    select r->'registration'->'owner_operator'->>'owner_operator_number' owner, p->>'product_code' code,
           min(nullif(p->>'created_date','')::date) first
    from x, jsonb_array_elements(coalesce(r->'products','[]'::jsonb)) p
    where p->>'product_code' is not null
    group by 1, 2`;
  const firmIds = [...touched];
  await sql`delete from firm_product_codes where tenant_id = ${tenantId} and firm_id = any(${firmIds}::uuid[]) and source = 'registrationlisting'`;
  // Merged owners map to one firm: keep one row per (firm, code) with the earliest date.
  const byKey = new Map<string, { tenant_id: string; firm_id: string; product_code: string; first_listed: Date | null; source: string }>();
  for (const c of codes) {
    const firmId = ownerToFirm.get(c.owner);
    if (!firmId) continue;
    const key = `${firmId}|${c.code}`;
    const prev = byKey.get(key);
    if (!prev || (c.first && (!prev.first_listed || c.first < prev.first_listed))) {
      byKey.set(key, { tenant_id: tenantId, firm_id: firmId, product_code: c.code, first_listed: c.first, source: "registrationlisting" });
    }
  }
  const codeRows = [...byKey.values()];
  for (let i = 0; i < codeRows.length; i += 2000) {
    await sql`insert into firm_product_codes ${sql(codeRows.slice(i, i + 2000) as never[], "tenant_id", "firm_id", "product_code", "first_listed", "source")}
              on conflict (tenant_id, firm_id, product_code) do update set first_listed = least(firm_product_codes.first_listed, excluded.first_listed)`;
  }

  // Brands: UDI labeler (company_name) matched to a firm by normalised name, exact then trigram ≥ 0.85.
  let brands = 0;
  if (loads.udi) {
    const udi = await sql<{ company: string; brands: string[]; emails: string[] }[]>`
      select record->>'company_name' company, array_agg(distinct record->>'brand_name') brands,
             coalesce(array_agg(c->>'email') filter (where c->>'email' is not null), '{}') emails
      from raw_fda_udi left join lateral jsonb_array_elements(coalesce(record->'customer_contacts','[]'::jsonb)) c on true
      where load_id = ${loads.udi} and coalesce(record->>'company_name','') <> ''
      group by 1`;
    for (const u of udi) {
      const firmId = await matchFirm(sql, tenantId, u.company);
      if (!firmId) continue;
      // Website domain from the labeler's support email, unless research or a person already set one.
      const domain = mode(u.emails.map(domainFromEmail).filter((d): d is string => !!d));
      if (domain) await sql`update firms set domain = ${domain} where id = ${firmId} and domain is null`;
      await sql`insert into firm_identifiers (tenant_id, firm_id, kind, value) values (${tenantId}, ${firmId}, 'udi_company', ${u.company})
                on conflict (tenant_id, kind, value) do update set firm_id = excluded.firm_id`;
      const rows = u.brands.filter((b) => b && b.trim()).map((b) => ({ tenant_id: tenantId, firm_id: firmId, brand: b.trim().slice(0, 200) }));
      if (rows.length) {
        const ins = await sql`insert into firm_brands ${sql(rows as never[], "tenant_id", "firm_id", "brand")} on conflict do nothing returning 1`;
        brands += ins.length;
      }
    }
  }

  // 510(k) applicants as identifiers (clearance holders).
  if (loads.k510) {
    const apps = await sql<{ applicant: string }[]>`
      select distinct record->>'applicant' applicant from raw_fda_510k where load_id = ${loads.k510} and coalesce(record->>'applicant','') <> ''`;
    for (const a of apps) {
      const firmId = await matchFirm(sql, tenantId, a.applicant);
      if (firmId) {
        await sql`insert into firm_identifiers (tenant_id, firm_id, kind, value) values (${tenantId}, ${firmId}, 'k_applicant', ${a.applicant})
                  on conflict (tenant_id, kind, value) do update set firm_id = excluded.firm_id`;
      }
    }
  }

  const { merged, review } = await similarNames(sql, tenantId);
  const [{ n }] = await sql<{ n: number }[]>`select count(*)::int n from firms where tenant_id = ${tenantId} and merged_into is null`;
  return { firms: n, created, codes: codeRows.length, brands, merged, review };
}

/** Firm for a free-text company name: exact normalised match, else best trigram ≥ AUTO_MERGE. */
export async function matchFirm(sql: postgres.Sql, tenantId: string, company: string): Promise<string | null> {
  const norm = normalizeName(company);
  if (!norm) return null;
  const [hit] = await sql<{ id: string }[]>`
    select coalesce(merged_into, id) id from firms where tenant_id = ${tenantId} and name_norm = ${norm} limit 1`;
  if (hit) return hit.id;
  const [near] = await sql<{ id: string }[]>`
    select coalesce(merged_into, id) id from firms
    where tenant_id = ${tenantId} and name_norm % ${norm} and similarity(name_norm, ${norm}) >= ${AUTO_MERGE}
    order by similarity(name_norm, ${norm}) desc limit 1`;
  return near?.id ?? null;
}

/** Same-country name pairs: ≥ 0.85 merged, 0.6–0.85 queued for review. */
async function similarNames(sql: postgres.Sql, tenantId: string): Promise<{ merged: number; review: number }> {
  const pairs = await sql.begin(async (tx) => {
    await tx`select set_config('pg_trgm.similarity_threshold', ${String(REVIEW_MIN)}, true)`;
    return tx<{ a: string; b: string; s: number; a_codes: number; b_codes: number }[]>`
      select a.id a, b.id b, similarity(a.name_norm, b.name_norm)::float s,
             (select count(*) from firm_product_codes where firm_id = a.id)::int a_codes,
             (select count(*) from firm_product_codes where firm_id = b.id)::int b_codes
      from firms a join firms b
        on b.tenant_id = a.tenant_id and a.id < b.id and a.name_norm % b.name_norm
       and coalesce(a.country, '') = coalesce(b.country, '')
      where a.tenant_id = ${tenantId} and a.merged_into is null and b.merged_into is null`;
  });
  let merged = 0, review = 0;
  const gone = new Set<string>();
  for (const p of pairs.sort((x, y) => y.s - x.s)) {
    if (gone.has(p.a) || gone.has(p.b)) continue;
    const decided = await sql<{ decision: string | null }[]>`
      select decision from firm_merge_review where tenant_id = ${tenantId}
        and least(firm_a, firm_b) = least(${p.a}::uuid, ${p.b}::uuid) and greatest(firm_a, firm_b) = greatest(${p.a}::uuid, ${p.b}::uuid)`;
    if (decided[0]?.decision === "keep_separate") continue;
    if (p.s >= AUTO_MERGE) {
      const [keep, drop] = p.a_codes >= p.b_codes ? [p.a, p.b] : [p.b, p.a];
      await mergeFirms(sql, tenantId, keep, drop);
      gone.add(drop);
      merged++;
    } else if (!decided.length) {
      await sql`insert into firm_merge_review (tenant_id, firm_a, firm_b, similarity) values (${tenantId}, ${p.a}, ${p.b}, ${p.s.toFixed(3)})
                on conflict do nothing`;
      review++;
    }
  }
  return { merged, review };
}

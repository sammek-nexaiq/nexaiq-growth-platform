/**
 * Discovery end to end on synthetic openFDA records: ingest → resolve → score.
 * Needs a migrated TEST_DATABASE_URL.
 */
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FdaEndpoint } from "@/lib/connectors/openfda";
import { runFdaIngest } from "@/lib/discovery/ingest";
import { resolveFirms } from "@/lib/discovery/resolve";
import { scoreFirms } from "@/lib/discovery/score";

const url = process.env.TEST_DATABASE_URL;
const T = `disc${Date.now()}`;

const reg = (owner: string, name: string, fei: string, country: string, types: string[], codes: [string, string][]) => ({
  establishment_type: types,
  registration: {
    registration_number: fei, fei_number: fei, name, iso_country_code: country, status_code: "1", reg_expiry_date_year: "2099",
    owner_operator: { owner_operator_number: owner, firm_name: name },
  },
  products: codes.map(([product_code, created_date]) => ({ product_code, created_date })),
});

const RELABEL = ["Repack or Relabel Medical Device"];
const MAKER = ["Manufacture Medical Device"];
const SPEC = ["Develop Specifications But Do Not Manufacture At This Facility"];

const REGS = [
  reg("1", "Alpha Relabel Inc", "11", "US", RELABEL, [["AAA", "2025-02-01"], ["BBB", "2024-05-01"]]),
  reg("2", "Beta Devices Corp", "22", "US", MAKER, [["AAA", "2010-01-01"], ["ZZZ", "2010-01-01"], ["YYY", "2010-01-01"]]),
  reg("3", "Gamma Spec LLC", "33", "US", SPEC, [["BBB", "2024-03-01"]]),
  reg("4", "Gamma Spec, L.L.C.", "44", "US", SPEC, [["AAA", "2024-04-01"]]), // same company, other owner number → auto-merge
  reg("5", "Delta Medical Supply", "55", "US", RELABEL, [["AAA", "2020-01-01"]]),
  reg("6", "Delta Medical Supplies Group", "66", "US", RELABEL, [["BBB", "2020-01-01"]]), // similar → review
  reg("7", "Euro Relabel GmbH", "77", "DE", RELABEL, [["AAA", "2025-01-01"]]), // not an allowed country
  reg("8", "Our Own Factory", "88", "IN", MAKER, [["AAA", "2015-01-01"]]), // the tenant itself
  reg("9", "Big Customer Inc", "99", "US", RELABEL, [["AAA", "2025-01-01"]]), // a current customer
];
const UDI = [
  { public_device_record_key: "u1", company_name: "ALPHA RELABEL, INC.", brand_name: "AlphaOne" },
  { public_device_record_key: "u2", company_name: "Alpha Relabel Inc", brand_name: "AlphaTwo" },
];

const fakeFetch = (data: Record<string, Record<string, unknown>[]>) =>
  async function* (endpoint: FdaEndpoint): AsyncGenerator<Record<string, unknown>[], number> {
    const rows = data[endpoint] ?? [];
    if (rows.length) yield rows;
    return rows.length;
  };

describe.skipIf(!url)("discovery pipeline (db)", () => {
  let sql: postgres.Sql;
  let tenantId = "";

  beforeAll(async () => {
    sql = postgres(url!, { prepare: false, max: 2, onnotice: () => {} });
    const config = {
      self: { owner_operator_number: "8" },
      exclusions: { customers: ["Big Customer", "TO_FILL"], countries_allowed: ["US"] },
      scoring: { tier_a_size: 2, tier_a_min_score: 50 },
    };
    const [t] = await sql<{ id: string }[]>`insert into tenants (slug, name, config) values (${T}, 'Test Maker', ${sql.json(config)}) returning id`;
    tenantId = t.id;
    await sql`insert into capability_codes (tenant_id, product_code, strength) values (${tenantId}, 'AAA', 1), (${tenantId}, 'BBB', 0.5)`;
    await sql`insert into scoring_weights (tenant_id, version, weights) values (${tenantId}, 1, ${sql.json({ overlap: 35, buyer_type: 30, activity: 15, brands: 10, market: 10 })})`;
  });

  afterAll(async () => {
    await sql`delete from tenants where slug = ${T}`;
    await sql.end();
  });

  const deps = {
    fetchAll: fakeFetch({ registrationlisting: REGS, udi: UDI, "510k": [{ k_number: "K1", applicant: "Beta Devices Corp" }], classification: [{ product_code: "AAA", device_name: "A thing" }] }),
    total: async () => 1,
  };

  it("ingests raw rows per load", async () => {
    const res = await runFdaIngest(sql, tenantId, deps);
    expect(res.codes).toEqual(["AAA", "BBB"]);
    expect(res.loads.registrationlisting.records).toBe(REGS.length);
    expect(res.loads.udi.records).toBe(2);
    expect(res.loads.owner_listings.records).toBe(REGS.length);
  });

  it("resolves one firm per company, merges exact duplicates, queues near ones", async () => {
    const res = await resolveFirms(sql, tenantId);
    expect(res.merged).toBe(1);
    const firms = await sql<{ name: string; merged: boolean }[]>`select name, merged_into is not null merged from firms where tenant_id = ${tenantId}`;
    expect(firms.filter((f) => !f.merged)).toHaveLength(8);
    const review = await sql`select 1 from firm_merge_review where tenant_id = ${tenantId}`;
    expect(review.length).toBeGreaterThanOrEqual(1);
    const brands = await sql<{ brand: string }[]>`select b.brand from firm_brands b join firms f on f.id = b.firm_id where f.owner_operator_number = '1' order by 1`;
    expect(brands.map((b) => b.brand)).toEqual(["AlphaOne", "AlphaTwo"]);
    const [gamma] = await sql<{ n: number }[]>`
      select count(*)::int n from firm_product_codes p join firms f on f.id = p.firm_id where f.owner_operator_number in ('3','4') and f.merged_into is null`;
    expect(gamma.n).toBe(2);
  });

  it("is idempotent on re-run", async () => {
    await resolveFirms(sql, tenantId);
    const [{ n }] = await sql<{ n: number }[]>`select count(*)::int n from firms where tenant_id = ${tenantId}`;
    expect(n).toBe(9);
    const dup = await sql`select 1 from firm_merge_review where tenant_id = ${tenantId} group by least(firm_a, firm_b), greatest(firm_a, firm_b) having count(*) > 1`;
    expect(dup.length).toBe(0);
  });

  it("excludes customer, tenant itself and other countries, then scores and tiers", async () => {
    const res = await scoreFirms(sql, tenantId);
    expect(res.excluded.customer).toBe(1);
    expect(res.excluded.manual).toBe(1);
    expect(res.excluded.country).toBe(1);
    expect(res.candidates).toBe(5);
    const rows = await sql<{ name: string; score: string; tier: string; reasons: string }[]>`
      select f.name, s.score::text, s.tier, s.reasons from firm_scores s join firms f on f.id = s.firm_id where s.run_id = ${res.runId} order by s.score desc`;
    expect(rows[0].name).toBe("Alpha Relabel Inc");
    expect(rows[0].reasons).toContain("Relabeler/repackager; 2 of 2 listed codes are codes Test Maker makes");
    expect(rows.find((r) => r.name === "Beta Devices Corp")!.tier).not.toBe("A");
    expect(rows.filter((r) => r.tier === "A").length).toBeLessThanOrEqual(2);
    const events = await sql`select 1 from pipeline_events where tenant_id = ${tenantId} and stage = 'candidate'`;
    expect(events.length).toBe(5);
  });
});

import "server-only";
import type postgres from "postgres";
import { isPlaceholder } from "../tenant/config";
import { normalizeName } from "./normalize";

/**
 * Phase 2 exclusions and scoring (BUILD_PACK §4.1). Signals come from the
 * `v_firm_signals` view; weights from the newest `scoring_weights` version.
 * score = 100 × Σ(w·s) / Σw. Tiers: A = top `tier_a_size` with score ≥ min,
 * B = next 100, C = rest.
 */
export const SIGNALS = ["overlap", "buyer_type", "activity", "brands", "market"] as const;
export type Signal = (typeof SIGNALS)[number];
export type Signals = Record<Signal, number>;

export function weightedScore(s: Signals, w: Record<string, number>): number {
  const total = SIGNALS.reduce((a, k) => a + (w[k] ?? 0), 0);
  if (total <= 0) return 0;
  const sum = SIGNALS.reduce((a, k) => a + (w[k] ?? 0) * (s[k] ?? 0), 0);
  return Math.round((10000 * sum) / total) / 100;
}

export function assignTiers<T extends { score: number }>(rows: T[], tierASize: number, tierAMin: number): (T & { tier: "A" | "B" | "C" })[] {
  const sorted = [...rows].sort((a, b) => b.score - a.score);
  let a = 0;
  let b = 0;
  return sorted.map((r) => {
    if (a < tierASize && r.score >= tierAMin) {
      a++;
      return { ...r, tier: "A" as const };
    }
    if (b < 100) {
      b++;
      return { ...r, tier: "B" as const };
    }
    return { ...r, tier: "C" as const };
  });
}

export function buyerTypeLabel(tags: string[], signal: number): string {
  if (tags.includes("Relabel") || tags.includes("Repack")) return "Relabeler/repackager";
  if (tags.includes("Private Label Distributor")) return "Private-label distributor";
  if (tags.includes("Specification Developer")) return "Specification developer";
  if (signal >= 0.7) return "Own-brand labeler, no manufacturing listed";
  return "Manufacturer";
}

/** Plain-language reasons built from the signals (never by a model). */
export function reasonsText(x: {
  tags: string[]; buyerType: number; matched: number; nCodes: number; newListings: number; nBrands: number; country: string | null; tenantName: string;
}): string {
  const parts = [buyerTypeLabel(x.tags, x.buyerType)];
  parts.push(`${x.matched} of ${x.nCodes} listed codes are codes ${x.tenantName} makes`);
  if (x.newListings > 0) parts.push(`${x.newListings} new listing${x.newListings === 1 ? "" : "s"} since 2024`);
  if (x.nBrands > 0) parts.push(`${x.nBrands} brand${x.nBrands === 1 ? "" : "s"} in UDI`);
  parts.push(x.country ?? "country unknown");
  return parts.join("; ");
}

type Cfg = {
  name?: string;
  self?: { owner_operator_number?: string };
  never_name?: string[];
  exclusions?: { customers?: string[]; agent_network?: string[]; competitor_domains?: string[]; countries_allowed?: string[] };
  scoring?: { tier_a_size?: number; tier_a_min_score?: number };
};

const real = (xs: string[] | undefined) => (xs ?? []).filter((x) => x && !isPlaceholder(x) && !/^TO_/.test(x));

/** Replace config-sourced exclusion rules with the current config; manual rules stay. */
export async function syncExclusions(sql: postgres.Sql, tenantId: string, cfg: Cfg): Promise<number> {
  const rules: { reason: string; name_pattern?: string; domain?: string; firm_id?: string; note: string }[] = [];
  for (const n of [...real(cfg.exclusions?.customers), ...real(cfg.never_name)]) rules.push({ reason: "customer", name_pattern: normalizeName(n), note: n });
  for (const n of real(cfg.exclusions?.agent_network)) rules.push({ reason: "agent_network", name_pattern: normalizeName(n), note: n });
  for (const d of real(cfg.exclusions?.competitor_domains)) rules.push({ reason: "competitor", domain: d.toLowerCase(), note: d });
  const self = cfg.self?.owner_operator_number;
  if (self) {
    const [f] = await sql<{ id: string }[]>`select id from firms where tenant_id = ${tenantId} and owner_operator_number = ${self}`;
    if (f) rules.push({ reason: "manual", firm_id: f.id, note: "tenant itself" });
  }
  await sql.begin(async (tx) => {
    await tx`delete from exclusions where tenant_id = ${tenantId} and source = 'config'`;
    for (const r of rules) {
      await tx`insert into exclusions (tenant_id, firm_id, domain, name_pattern, reason, note, source)
               values (${tenantId}, ${r.firm_id ?? null}, ${r.domain ?? null}, ${r.name_pattern ?? null}, ${r.reason}, ${r.note}, 'config')`;
    }
  });
  return rules.length;
}

export type ScoreResult = { runId: string; candidates: number; excluded: Record<string, number>; tiers: Record<string, number> };

export async function scoreFirms(sql: postgres.Sql, tenantId: string): Promise<ScoreResult> {
  const [t] = await sql<{ name: string; config: Cfg }[]>`select name, config from tenants where id = ${tenantId}`;
  const cfg = t.config;
  await syncExclusions(sql, tenantId, cfg);

  const [w] = await sql<{ version: number; weights: Record<string, number> }[]>`
    select version, weights from scoring_weights where tenant_id = ${tenantId} order by version desc limit 1`;
  if (!w) throw new Error("no scoring weights for tenant");

  const allowed = real(cfg.exclusions?.countries_allowed);
  const rows = await sql<
    (Signals & { firm_id: string; n_codes: number; new_listings: number; n_brands: number; country: string | null; tags: string[]; matched: number; excluded: string | null })[]
  >`
    select s.firm_id, s.overlap::float, s.buyer_type::float, s.activity::float, s.brands::float, s.market::float,
           s.n_codes::int, s.new_listings::int, s.n_brands::int, f.country, f.establishment_types tags,
           (select count(*) from firm_product_codes p join capability_codes c on c.tenant_id = p.tenant_id and c.product_code = p.product_code
             where p.firm_id = f.id)::int matched,
           coalesce(
             (select e.reason from exclusions e where e.tenant_id = f.tenant_id and (
                e.firm_id = f.id
                or (e.domain is not null and f.domain is not null and lower(f.domain) = e.domain)
                or (e.name_pattern is not null and e.name_pattern <> '' and f.name_norm like '%' || e.name_pattern || '%'))
              limit 1),
             (select 'suppressed' from suppressions sp where sp.tenant_id = f.tenant_id and sp.kind = 'domain'
                and f.domain is not null and lower(f.domain) = sp.value limit 1),
             case when ${allowed.length > 0} and not (coalesce(f.country, '') = any(${allowed}::text[])) then 'country' end
           ) excluded
    from v_firm_signals s join firms f on f.id = s.firm_id
    where s.tenant_id = ${tenantId} and f.merged_into is null`;

  // Inactive registrations never reach the view (it filters f.active); count them for the stats.
  const [{ inactive }] = await sql<{ inactive: number }[]>`
    select count(*)::int inactive from firms where tenant_id = ${tenantId} and not active and merged_into is null`;

  const excluded: Record<string, number> = { inactive };
  const scored = rows
    .filter((r) => {
      if (r.excluded) excluded[r.excluded] = (excluded[r.excluded] ?? 0) + 1;
      return !r.excluded;
    })
    .map((r) => ({
      firm_id: r.firm_id,
      score: weightedScore(r, w.weights),
      signals: Object.fromEntries(SIGNALS.map((k) => [k, r[k]])) as Signals,
      reasons: reasonsText({
        tags: r.tags, buyerType: r.buyer_type, matched: r.matched, nCodes: r.n_codes, newListings: r.new_listings,
        nBrands: r.n_brands, country: r.country, tenantName: t.name,
      }),
    }));

  const tiered = assignTiers(scored, cfg.scoring?.tier_a_size ?? 50, cfg.scoring?.tier_a_min_score ?? 60);
  const tiers = { A: 0, B: 0, C: 0 } as Record<string, number>;
  for (const r of tiered) tiers[r.tier]++;

  const runId = await sql.begin(async (tx) => {
    const [run] = await tx<{ id: string }[]>`
      insert into scoring_runs (tenant_id, weights_version, stats)
      values (${tenantId}, ${w.version}, ${tx.json({ candidates: scored.length, excluded, tiers } as postgres.JSONValue)}) returning id`;
    const rowsOut = tiered.map((r) => ({
      run_id: run.id, tenant_id: tenantId, firm_id: r.firm_id, score: r.score, tier: r.tier,
      signals: tx.json(r.signals as unknown as postgres.JSONValue), reasons: r.reasons,
    }));
    for (let i = 0; i < rowsOut.length; i += 1000) {
      await tx`insert into firm_scores ${tx(rowsOut.slice(i, i + 1000) as never[], "run_id", "tenant_id", "firm_id", "score", "tier", "signals", "reasons")}`;
    }
    // Every scored firm enters the pipeline as a candidate once.
    await tx`insert into pipeline_events (tenant_id, firm_id, stage, note)
             select ${tenantId}, s.firm_id, 'candidate', 'scored' from firm_scores s
             where s.run_id = ${run.id} and not exists (select 1 from pipeline_events p where p.firm_id = s.firm_id)`;
    return run.id;
  });

  return { runId, candidates: scored.length, excluded, tiers };
}

import "server-only";
import { createHash } from "node:crypto";
import type postgres from "postgres";
import { CODE_FIELD, fdaTotal, fetchFdaAll, searchFor, SKIP_CAP, type FdaEndpoint } from "../connectors/openfda";

/**
 * Phase 1 ingest (BUILD_PACK §4.1): query openFDA by the tenant's product codes
 * and store every record raw, per load. Re-running creates new loads; older
 * loads beyond KEEP_LOADS per source are pruned so the database stays small.
 */
const KEEP_LOADS = 2;
const OWNER_BATCH = 20;

type Rec = Record<string, unknown>;
const pick = (o: unknown, keys: string[]): Rec =>
  Object.fromEntries(keys.filter((k) => o && typeof o === "object" && k in (o as Rec)).map((k) => [k, (o as Rec)[k]]));

/**
 * Trimmed records for the two big loads (owner listings, UDI): only the fields
 * resolution and scoring read (docs/fda-fields.md). Code-based registration and
 * 510(k) loads stay whole. Keeps a run near 60 MB instead of 300 MB.
 */
export function trimRegistration(r: Rec): Rec {
  const reg = (r.registration ?? {}) as Rec;
  return {
    establishment_type: r.establishment_type,
    proprietary_name: r.proprietary_name,
    registration: {
      ...pick(reg, ["registration_number", "fei_number", "status_code", "name", "city", "state_code", "iso_country_code", "reg_expiry_date_year"]),
      owner_operator: pick(reg.owner_operator, ["owner_operator_number", "firm_name"]),
    },
    products: ((r.products as Rec[] | undefined) ?? []).map((p) => pick(p, ["product_code", "created_date", "owner_operator_number"])),
  };
}
export function trimUdi(r: Rec): Rec {
  return {
    ...pick(r, ["public_device_record_key", "brand_name", "company_name", "labeler_duns_number", "commercial_distribution_status", "publish_date", "record_status"]),
    product_codes: ((r.product_codes as Rec[] | undefined) ?? []).map((p) => pick(p, ["code", "name"])),
    // Only the address: its domain is the firm's likely website (resolve.ts).
    customer_contacts: ((r.customer_contacts as Rec[] | undefined) ?? []).map((c) => pick(c, ["email"])).filter((c) => c.email),
  };
}

type Fetcher = typeof fetchFdaAll;
type Totaler = typeof fdaTotal;
export type IngestDeps = { fetchAll: Fetcher; total: Totaler; signal?: AbortSignal; log?: (m: string, x?: object) => void };

const RAW_TABLE = {
  registrationlisting: "raw_fda_registration",
  udi: "raw_fda_udi",
  "510k": "raw_fda_510k",
} as const;

const sha = (v: unknown) => createHash("sha1").update(JSON.stringify(v)).digest("hex").slice(0, 16);

/** Stable key per raw record (unique within a load). */
export function recordKey(endpoint: Exclude<FdaEndpoint, "classification">, r: Record<string, unknown>): string {
  if (endpoint === "udi") return String(r.public_device_record_key ?? sha(r));
  if (endpoint === "510k") return String(r.k_number ?? sha(r));
  const reg = (r.registration ?? {}) as Record<string, unknown>;
  return `${reg.registration_number ?? reg.fei_number ?? "none"}:${sha(r)}`;
}

/** Split a code list so each query's total stays under the skip cap. */
export async function planQueries(endpoint: FdaEndpoint, codes: string[], total: Totaler, signal?: AbortSignal): Promise<string[]> {
  const field = CODE_FIELD[endpoint];
  const all = searchFor(field, codes);
  if (codes.length <= 1 || (await total(endpoint, all, signal)) < SKIP_CAP) return [all];
  return codes.map((c) => searchFor(field, [c]));
}

async function storeLoad(
  sql: postgres.Sql,
  tenantId: string,
  endpoint: Exclude<FdaEndpoint, "classification">,
  queries: string[],
  deps: IngestDeps,
  trim?: (r: Rec) => Rec,
): Promise<{ loadId: string; records: number }> {
  const [load] = await sql<{ id: string }[]>`
    insert into fda_loads (tenant_id, source, query) values (${tenantId}, ${endpoint}, ${queries.join(" | ").slice(0, 4000)})
    returning id`;
  let records = 0;
  const table = RAW_TABLE[endpoint];
  for (const q of queries) {
    const it = deps.fetchAll(endpoint, q, deps.signal);
    for (;;) {
      const next = await it.next();
      if (next.done) {
        if (next.value >= SKIP_CAP) deps.log?.("openfda query over skip cap; truncated", { endpoint, total: next.value });
        break;
      }
      const rows = next.value.map((r) => ({
        load_id: load.id,
        tenant_id: tenantId,
        record: sql.json((trim ? trim(r) : r) as postgres.JSONValue),
        record_key: recordKey(endpoint, r),
      }));
      const inserted = await sql`
        insert into ${sql(table)} ${sql(rows as never[], "load_id", "tenant_id", "record", "record_key")}
        on conflict (tenant_id, load_id, record_key) do nothing returning 1`;
      records += inserted.length;
    }
  }
  await sql`update fda_loads set records = ${records}, finished_at = now() where id = ${load.id}`;
  return { loadId: load.id, records };
}

/** Drop raw rows of all but the newest KEEP_LOADS finished loads per source. */
async function prune(sql: postgres.Sql, tenantId: string) {
  await sql`
    delete from fda_loads where tenant_id = ${tenantId} and id in (
      select id from (
        select id, row_number() over (partition by source order by id desc) rn
        from fda_loads where tenant_id = ${tenantId} and finished_at is not null
      ) x where rn > ${KEEP_LOADS})`;
}

export type IngestResult = {
  codes: string[];
  classification: number;
  loads: Record<string, { loadId: string; records: number }>;
};

export async function runFdaIngest(sql: postgres.Sql, tenantId: string, deps: IngestDeps): Promise<IngestResult> {
  const codes = (
    await sql<{ product_code: string }[]>`select product_code from capability_codes where tenant_id = ${tenantId} order by 1`
  ).map((r) => r.product_code);
  if (codes.length === 0) throw new Error("tenant has no capability codes (fill config.capabilities.product_codes)");

  // Classification: code names and device class (global reference table).
  let classification = 0;
  const cls = deps.fetchAll("classification", searchFor(CODE_FIELD.classification, codes), deps.signal);
  for (;;) {
    const next = await cls.next();
    if (next.done) break;
    for (const r of next.value) {
      const code = String(r.product_code ?? "");
      if (!code) continue;
      await sql`
        insert into fda_product_codes (product_code, device_name, device_class, medical_specialty)
        values (${code}, ${String(r.device_name ?? "")}, ${String(r.device_class ?? "")}, ${String(r.medical_specialty_description ?? "")})
        on conflict (product_code) do update set device_name = excluded.device_name,
          device_class = excluded.device_class, medical_specialty = excluded.medical_specialty`;
      classification++;
    }
  }

  const loads: IngestResult["loads"] = {};
  for (const ep of ["registrationlisting", "udi", "510k"] as const) {
    loads[ep] = await storeLoad(sql, tenantId, ep, await planQueries(ep, codes, deps.total, deps.signal), deps, ep === "udi" ? trimUdi : undefined);
    deps.log?.("openfda load stored", { endpoint: ep, ...loads[ep] });
  }

  // Full listings of every owner/operator found, so overlap compares against ALL their codes.
  const owners = (
    await sql<{ o: string }[]>`
      select distinct record->'registration'->'owner_operator'->>'owner_operator_number' o
      from raw_fda_registration where load_id = ${loads.registrationlisting.loadId}`
  )
    .map((r) => r.o)
    .filter((o): o is string => !!o);
  const OWNER_FIELD = "registration.owner_operator.owner_operator_number";
  const ownerQueries: string[] = [];
  for (let i = 0; i < owners.length; i += OWNER_BATCH) {
    const batch = owners.slice(i, i + OWNER_BATCH);
    const q = searchFor(OWNER_FIELD, batch);
    // A batch over the skip cap is split per owner, so no firm's listings are cut off.
    if ((await deps.total("registrationlisting", q, deps.signal)) < SKIP_CAP) ownerQueries.push(q);
    else ownerQueries.push(...batch.map((o) => searchFor(OWNER_FIELD, [o])));
  }
  if (ownerQueries.length) {
    loads.owner_listings = await storeLoad(sql, tenantId, "registrationlisting", ownerQueries, deps, trimRegistration);
    await sql`update fda_loads set query = ${"owners: " + owners.length} where id = ${loads.owner_listings.loadId}`;
  }

  await prune(sql, tenantId);
  return { codes, classification, loads };
}

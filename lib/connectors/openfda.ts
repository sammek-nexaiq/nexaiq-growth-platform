import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "../env";
import { fetchWithRetry } from "./http";

/**
 * openFDA device endpoints (BUILD_PACK §4.1, §6). Search by product code, page
 * with limit/skip. openFDA caps skip at 25 000, so a query whose total is larger
 * is split by the caller (one code at a time). CONNECTOR_MODE=fixture reads
 * tests/fixtures/openfda/<endpoint>.json ({ results: [...] }) and pages over it.
 */
export type FdaEndpoint = "registrationlisting" | "udi" | "510k" | "classification";

export const PAGE_LIMIT = 1000;
export const SKIP_CAP = 25_000;
const BASE = "https://api.fda.gov/device";

/** Field to search by product code, per endpoint (confirmed live, docs/fda-fields.md). */
export const CODE_FIELD: Record<FdaEndpoint, string> = {
  registrationlisting: "products.product_code",
  udi: "product_codes.code",
  "510k": "product_code",
  classification: "product_code",
};

export type FdaPage = { total: number; results: Record<string, unknown>[] };

/** `field:("A"+"B")`, the OR form openFDA accepts. */
export function searchFor(field: string, values: string[]): string {
  const quoted = values.map((v) => `"${v.replace(/"/g, "")}"`).join("+");
  return `${field}:(${quoted})`;
}

function fixturePage(endpoint: FdaEndpoint, skip: number, limit: number): FdaPage {
  const file = join(process.cwd(), "tests", "fixtures", "openfda", `${endpoint}.json`);
  const all = (JSON.parse(readFileSync(file, "utf8")) as { results: Record<string, unknown>[] }).results;
  return { total: all.length, results: all.slice(skip, skip + limit) };
}

export async function fetchFdaPage(
  endpoint: FdaEndpoint,
  search: string,
  skip = 0,
  limit = PAGE_LIMIT,
  signal?: AbortSignal,
): Promise<FdaPage> {
  if (env().CONNECTOR_MODE === "fixture") return fixturePage(endpoint, skip, limit);
  // openFDA wants literal + and quotes in the search value; encode only what would break the URL.
  const q = search.replace(/ /g, "+").replace(/"/g, "%22");
  const key = process.env.OPENFDA_API_KEY ? `&api_key=${encodeURIComponent(process.env.OPENFDA_API_KEY)}` : "";
  const url = `${BASE}/${endpoint}.json?search=${q}&limit=${limit}&skip=${skip}${key}`;
  const res = await fetchWithRetry(url, { passStatuses: [404], timeoutMs: 30_000, retries: 4, signal });
  if (res.status === 404) return { total: 0, results: [] }; // openFDA: "No matches found!"
  const body = (await res.json()) as { meta?: { results?: { total?: number } }; results?: Record<string, unknown>[] };
  return { total: body.meta?.results?.total ?? 0, results: body.results ?? [] };
}

/** Every record for a search, page by page, within the skip cap. */
export async function* fetchFdaAll(
  endpoint: FdaEndpoint,
  search: string,
  signal?: AbortSignal,
): AsyncGenerator<Record<string, unknown>[], number> {
  let skip = 0;
  let total = Infinity;
  while (skip < total && skip < SKIP_CAP) {
    const page = await fetchFdaPage(endpoint, search, skip, PAGE_LIMIT, signal);
    total = page.total;
    if (page.results.length === 0) break;
    yield page.results;
    skip += page.results.length;
  }
  return total === Infinity ? 0 : total;
}

/** Total only (limit=1), used to decide whether a code list must be split. */
export async function fdaTotal(endpoint: FdaEndpoint, search: string, signal?: AbortSignal): Promise<number> {
  return (await fetchFdaPage(endpoint, search, 0, 1, signal)).total;
}

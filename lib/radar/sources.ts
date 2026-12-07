import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "../env";
import { fetchFdaPage, searchFor } from "../connectors/openfda";

/**
 * Radar inputs (BUILD_PACK §4.6). Each candidate is one record the analyst
 * will summarise; `external_id` makes re-runs idempotent.
 */
export type RadarCandidate = {
  source: "patent_new" | "patent_term" | "clearance_510k";
  external_id: string;
  title: string;
  product_code: string | null;
  data: Record<string, unknown>;
};

export class SourceUnavailable extends Error {}

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const fixture = (name: string) => JSON.parse(readFileSync(join(process.cwd(), "tests", "fixtures", "radar", name), "utf8")) as Record<string, unknown>[];

/** New 510(k) clearances in the tenant's and adjacent product codes (openFDA). */
export async function recentClearances(codes: string[], since: Date, until: Date, signal?: AbortSignal): Promise<RadarCandidate[]> {
  if (!codes.length) return [];
  const rows =
    env().CONNECTOR_MODE === "fixture"
      ? fixture("510k.json")
      : (await fetchFdaPage("510k", `decision_date:[${ymd(since)} TO ${ymd(until)}] AND ${searchFor("product_code", codes)}`, 0, 100, signal)).results;
  return rows
    .filter((r) => codes.includes(String(r.product_code ?? "")))
    .map((r) => ({
      source: "clearance_510k" as const,
      external_id: String(r.k_number),
      title: String(r.device_name ?? r.k_number),
      product_code: String(r.product_code ?? "") || null,
      data: { k_number: r.k_number, device_name: r.device_name, applicant: r.applicant, decision_date: r.decision_date, product_code: r.product_code, statement_or_summary: r.statement_or_summary ?? null },
    }));
}

/**
 * Patents in the configured CPC groups: newly granted, and filed 19–20 years
 * ago (term end is an estimate). PatentsView's PatentSearch API has moved to
 * the USPTO Open Data Portal and its new endpoint is not confirmed yet, so
 * only fixture mode returns patents; live mode reports the source unavailable.
 */
export async function patents(cpcGroups: string[]): Promise<RadarCandidate[]> {
  if (!cpcGroups.length) return [];
  if (env().CONNECTOR_MODE !== "fixture") throw new SourceUnavailable("patent source not configured (PatentsView moved to the USPTO Open Data Portal; endpoint to confirm)");
  return fixture("patents.json")
    .filter((p) => (p.cpc as string[]).some((c) => cpcGroups.some((g) => c.startsWith(g))))
    .map((p) => ({
      source: p.kind === "term" ? ("patent_term" as const) : ("patent_new" as const),
      external_id: String(p.patent_id),
      title: String(p.title),
      product_code: null,
      data: p,
    }));
}

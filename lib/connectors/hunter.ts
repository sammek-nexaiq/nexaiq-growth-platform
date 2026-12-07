import "server-only";
import { env } from "../env";
import { fetchWithRetry } from "./http";

/**
 * Hunter domain search (optional, off by default: config.research.hunter_enabled
 * and HUNTER_API_KEY). Returns named people with an address Hunter knows.
 * Endpoint and fields: VERIFY against Hunter's API docs before turning it on.
 */
export async function hunterDomainSearch(domain: string, signal?: AbortSignal): Promise<{ full_name: string; title: string; email: string }[]> {
  const key = env().HUNTER_API_KEY;
  if (!key || env().CONNECTOR_MODE === "fixture") return [];
  const res = await fetchWithRetry(
    `https://api.hunter.io/v2/domain-search?domain=${encodeURIComponent(domain)}&type=personal&limit=10&api_key=${encodeURIComponent(key)}`,
    { timeoutMs: 20_000, retries: 2, signal },
  );
  const body = (await res.json()) as { data?: { emails?: { value: string; first_name?: string; last_name?: string; position?: string }[] } };
  return (body.data?.emails ?? [])
    .filter((e) => e.first_name && e.last_name && e.value)
    .map((e) => ({ full_name: `${e.first_name} ${e.last_name}`, title: e.position ?? "", email: e.value.toLowerCase() }));
}

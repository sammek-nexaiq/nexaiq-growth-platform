import "server-only";
import type postgres from "postgres";
import type { CallInput, CallResult } from "../ai";
import type { FirmResearch } from "../ai/prompts/firm-researcher";
import { wrapUntrusted } from "../ai/untrusted";
import { RobotsBlocked, BlockedHost, type Page } from "../connectors/web";
import type { VerifyResult } from "../connectors/verifier";
import { BUCKET_RANK, candidateEmails, emailsOnPage, inferPattern, roleBucket } from "./contacts";
import { verifyClaims, verifyPeople } from "./verify";

/**
 * Research one Tier A firm (BUILD_PACK §4.1): fetch up to 3 of its pages,
 * ask firm-researcher for claims and people, keep only claims whose quote is
 * on the page, then build up to 2 contacts and verify their addresses.
 */
export type ResearchDeps = {
  fetchPage: (url: string, signal?: AbortSignal) => Promise<Page>;
  runAgent: (input: CallInput) => Promise<CallResult<FirmResearch>>;
  verifyEmail: (email: string) => Promise<VerifyResult>;
  hunter?: (domain: string) => Promise<{ full_name: string; title: string; email: string }[]>;
  signal?: AbortSignal;
};

export type ResearchOutcome =
  | { status: "no_domain" | "no_pages" }
  | { status: "agent_failed"; error: string }
  | { status: "done"; pages: number; claims: number; dropped: number; contacts: number; verified: number };

const PRODUCT_HINT = /(product|catalog|catalogue|shop|store|devices|solutions|line)/i;
const ABOUT_HINT = /(about|team|leadership|management|company|who-we-are|our-story|contact)/i;
const host = (u: string) => new URL(u).hostname.replace(/^www\./, "");

/** Home page plus the best product link and the best about/team link on the same site. */
export function choosePages(home: Page, max: number): string[] {
  const same = home.links.filter((l) => {
    try {
      return host(l.href) === host(home.url) && !/\.(pdf|jpe?g|png|zip|docx?)$/i.test(l.href);
    } catch {
      return false;
    }
  });
  const pick = (re: RegExp) => same.find((l) => re.test(new URL(l.href).pathname) || re.test(l.label))?.href;
  const urls = [home.url, pick(PRODUCT_HINT), pick(ABOUT_HINT)].filter((u): u is string => !!u);
  return [...new Set(urls)].slice(0, max);
}

type Firm = { id: string; tenant_id: string; name: string; country: string | null; domain: string | null; establishment_types: string[] };

export async function researchFirm(sql: postgres.Sql, firmId: string, deps: ResearchDeps): Promise<ResearchOutcome> {
  const [firm] = await sql<Firm[]>`select id, tenant_id, name, country, domain, establishment_types from firms where id = ${firmId}`;
  if (!firm) throw new Error(`firm ${firmId} not found`);
  const [tenant] = await sql<{ name: string; config: Record<string, unknown> }[]>`select name, config from tenants where id = ${firm.tenant_id}`;
  const cfg = tenant.config as { description?: string; research?: { max_pages?: number; max_contacts_per_firm?: number }; capabilities?: { processes?: { label: string }[] } };
  if (!firm.domain) return { status: "no_domain" };

  // 1. Pages (robots-blocked or failing pages are skipped, not retried).
  const maxPages = cfg.research?.max_pages ?? 3;
  const pages: Page[] = [];
  let home: Page | null = null;
  try {
    home = await deps.fetchPage(`https://${firm.domain}/`, deps.signal);
  } catch (e) {
    if (!(e instanceof RobotsBlocked || e instanceof BlockedHost)) {
      try {
        home = await deps.fetchPage(`http://${firm.domain}/`, deps.signal);
      } catch {
        home = null;
      }
    }
  }
  if (home?.text) {
    pages.push(home);
    for (const url of choosePages(home, maxPages).slice(1)) {
      try {
        const p = await deps.fetchPage(url, deps.signal);
        if (p.text) pages.push(p);
      } catch {
        /* skip this page */
      }
    }
  }
  await sql`delete from web_pages where firm_id = ${firm.id}`;
  for (const p of pages) {
    await sql`insert into web_pages (tenant_id, firm_id, url, kind, status, text_content)
              values (${firm.tenant_id}, ${firm.id}, ${p.url}, ${p === home ? "home" : PRODUCT_HINT.test(p.url) ? "products" : "about"}, ${p.status}, ${p.text})`;
  }
  if (pages.length === 0) {
    await sql`insert into web_pages (tenant_id, firm_id, url, kind, status, text_content) values (${firm.tenant_id}, ${firm.id}, ${`https://${firm.domain}/`}, 'home', ${home?.status ?? 0}, '')`;
    return { status: "no_pages" };
  }

  // 2. Agent call. Page text is untrusted and goes only inside wrapUntrusted blocks.
  const codes = await sql<{ product_code: string; device_name: string | null }[]>`
    select p.product_code, c.device_name from firm_product_codes p left join fda_product_codes c on c.product_code = p.product_code
    where p.firm_id = ${firm.id} order by p.first_listed desc nulls last limit 25`;
  const brands = await sql<{ brand: string }[]>`select brand from firm_brands where firm_id = ${firm.id} limit 15`;
  const tenantMakes = [cfg.description ?? tenant.name, ...(cfg.capabilities?.processes ?? []).map((p) => p.label)].join("; ");
  const user =
    `Tenant makes: ${tenantMakes}\n` +
    `Firm: ${firm.name} (${firm.country ?? "unknown"}). FDA establishment types: ${firm.establishment_types.join(", ") || "unknown"}. ` +
    `Listed devices: ${codes.map((c) => `${c.product_code} ${c.device_name ?? ""}`.trim()).join("; ") || "none"}. ` +
    `Brands: ${brands.map((b) => b.brand).join(", ") || "none"}.\n` +
    `Pages:\n${pages.map((p) => wrapUntrusted(`URL: ${p.url}\n${p.text}`, "web_page")).join("\n")}\n` +
    `Research this firm.`;
  const res = await deps.runAgent({ tenantId: firm.tenant_id, messages: [{ role: "user", content: user }], ref: { table: "firms", id: firm.id } });
  if (!res.ok) return { status: "agent_failed", error: res.error };

  // 3. Code checks: quotes must be on the stated page; people must be printed there.
  const texts = pages.map((p) => ({ url: p.url, text: p.text }));
  const { kept, dropped } = verifyClaims(res.data.claims, texts);
  await sql`delete from research_claims where firm_id = ${firm.id} and checked_by is null`;
  for (const c of kept) {
    await sql`insert into research_claims (tenant_id, firm_id, claim, category, url, quote, quote_verified, confidence, ai_call_id)
              values (${firm.tenant_id}, ${firm.id}, ${c.claim}, ${c.category}, ${c.url}, ${c.quote}, true, ${c.confidence}, ${res.aiCallId})`;
  }

  // 4. Contacts: printed people first (preferred buckets), Hunter as fallback, max 2.
  const maxContacts = cfg.research?.max_contacts_per_firm ?? 2;
  const people = verifyPeople(res.data.people, texts)
    .map((p) => ({ ...p, bucket: roleBucket(p.title), source: "team_page" as const, email: null as string | null }))
    .sort((a, b) => BUCKET_RANK[a.bucket] - BUCKET_RANK[b.bucket]);
  if (people.length < maxContacts && deps.hunter) {
    for (const h of await deps.hunter(firm.domain)) {
      people.push({ full_name: h.full_name, title: h.title, url: "", bucket: roleBucket(h.title), source: "hunter" as never, email: h.email });
    }
    people.sort((a, b) => BUCKET_RANK[a.bucket] - BUCKET_RANK[b.bucket]);
  }
  const printed = pages.flatMap((p) => emailsOnPage(p.text, firm.domain!));
  const pattern = inferPattern(printed, people);
  let contacts = 0;
  let verified = 0;
  for (const p of people.slice(0, maxContacts)) {
    const candidates = p.email ? [p.email] : candidateEmails(p.full_name, firm.domain, pattern);
    let best: { email: string | null; status: VerifyResult["status"] } = { email: candidates[0] ?? null, status: "guess" };
    for (const email of candidates) {
      const v = await deps.verifyEmail(email);
      if (v.status === "verified") {
        best = { email, status: "verified" };
        break;
      }
      if (v.status === "risky" && best.status !== "risky") best = { email, status: "risky" };
      if (v.status === "invalid" && best.email === email) best = { email: null, status: "invalid" };
    }
    if (!best.email) continue;
    await sql`
      insert into contacts (tenant_id, firm_id, full_name, title, role_bucket, email, email_status, source, source_url)
      values (${firm.tenant_id}, ${firm.id}, ${p.full_name}, ${p.title}, ${p.bucket}, ${best.email}, ${best.status},
              ${p.email ? "hunter" : pattern ? "pattern" : "team_page"}, ${p.url || null})
      on conflict (tenant_id, email) do update set full_name = excluded.full_name, title = excluded.title,
        role_bucket = excluded.role_bucket, email_status = excluded.email_status, source_url = excluded.source_url`;
    contacts++;
    if (best.status === "verified") verified++;
  }

  // 5. Pipeline: researched (once per stage change).
  await sql`insert into pipeline_events (tenant_id, firm_id, stage, note)
            select ${firm.tenant_id}, ${firm.id}, 'researched', ${`${kept.length} claims, ${verified} verified contacts`}
            where not exists (select 1 from pipeline_events where firm_id = ${firm.id} and stage = 'researched')`;
  return { status: "done", pages: pages.length, claims: kept.length, dropped: dropped.length, contacts, verified };
}

/**
 * Contacts from research (BUILD_PACK §4.1): role buckets from titles, an email
 * pattern inferred per domain from addresses printed on the firm's pages, and
 * candidate addresses for the verifier. Pure functions, no I/O.
 */
export type RoleBucket = "sourcing" | "supply_chain" | "operations" | "product" | "executive" | "other";

const BUCKETS: [RoleBucket, RegExp][] = [
  ["sourcing", /\b(sourcing|procurement|purchasing|buyer|vendor|supplier)\b/i],
  ["supply_chain", /\b(supply chain|logistics|materials|planning)\b/i],
  ["operations", /\b(operations|manufacturing|production|quality|coo)\b/i],
  ["product", /\b(product|marketing|brand|r&d|engineering|development)\b/i],
  ["executive", /\b(ceo|founder|owner|president|managing director|chief|general manager|vp|vice president)\b/i],
];

export function roleBucket(title: string): RoleBucket {
  for (const [b, re] of BUCKETS) if (re.test(title)) return b;
  return "other";
}

/** Lower is better: the buckets the build pack prefers, in that order. */
export const BUCKET_RANK: Record<RoleBucket, number> = { sourcing: 0, supply_chain: 1, operations: 2, product: 3, executive: 4, other: 5 };

export type Pattern = "first.last" | "flast" | "first" | "firstlast" | "f.last" | "last" | "first_last" | "firstl";

const clean = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z]/g, "");

export function splitName(full: string): { first: string; last: string } | null {
  const parts = full.replace(/\b(dr|mr|mrs|ms|prof|phd|md|mba|jr|sr|ii|iii)\b\.?/gi, " ").trim().split(/\s+/).map(clean).filter(Boolean);
  if (parts.length < 2) return null;
  return { first: parts[0], last: parts[parts.length - 1] };
}

export function applyPattern(p: Pattern, n: { first: string; last: string }): string {
  switch (p) {
    case "first.last": return `${n.first}.${n.last}`;
    case "flast": return `${n.first[0]}${n.last}`;
    case "first": return n.first;
    case "firstlast": return `${n.first}${n.last}`;
    case "f.last": return `${n.first[0]}.${n.last}`;
    case "last": return n.last;
    case "first_last": return `${n.first}_${n.last}`;
    case "firstl": return `${n.first}${n.last[0]}`;
  }
}

const PATTERNS: Pattern[] = ["first.last", "flast", "first", "firstlast", "f.last", "first_last", "firstl", "last"];

/** Emails on the pages at this domain. */
export function emailsOnPage(text: string, domain: string): string[] {
  const re = new RegExp(`[a-z0-9._%+-]+@${domain.replace(/\./g, "\\.")}\\b`, "gi");
  return [...new Set((text.match(re) ?? []).map((e) => e.toLowerCase()))];
}

/** Pattern that explains a printed address of a printed person, if any. */
export function inferPattern(emails: string[], people: { full_name: string }[]): Pattern | null {
  for (const e of emails) {
    const local = e.split("@")[0];
    for (const p of people) {
      const n = splitName(p.full_name);
      if (!n) continue;
      const hit = PATTERNS.find((pat) => applyPattern(pat, n) === local);
      if (hit) return hit;
    }
  }
  return null;
}

/** Addresses to try, best first: the known pattern alone, else the common ones. */
export function candidateEmails(full: string, domain: string, known: Pattern | null): string[] {
  const n = splitName(full);
  if (!n) return [];
  const pats = known ? [known] : (["first.last", "flast", "first", "firstlast"] as Pattern[]);
  return [...new Set(pats.map((p) => `${applyPattern(p, n)}@${domain}`))];
}

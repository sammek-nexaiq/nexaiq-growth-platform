/**
 * Pure helpers for firm resolution (no DB): name normalisation and the mapping
 * from openFDA establishment-type strings to the tags `v_firm_signals` reads.
 */

const LEGAL_SUFFIXES = new Set([
  "inc", "incorporated", "llc", "l l c", "ltd", "limited", "corp", "corporation", "co", "company", "gmbh", "pvt",
  "private", "plc", "lp", "llp", "sa", "s a", "srl", "s r l", "ag", "bv", "b v", "nv", "oy", "ab", "as", "kg", "spa",
  "s p a", "pte", "pty", "sas", "sarl", "kft", "sro", "s r o", "the", "dba", "usa", "us",
]);

/** Lower-case, strip accents and punctuation, drop legal suffixes, collapse spaces. */
export function normalizeName(name: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\./g, "") // "S.A." → "sa", "L.L.C." → "llc"
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const words = base.split(" ");
  while (words.length > 1 && LEGAL_SUFFIXES.has(words[words.length - 1])) words.pop();
  while (words.length > 1 && words[0] === "the") words.shift();
  return words.join(" ");
}

/**
 * openFDA `establishment_type` strings (confirmed live, docs/fda-fields.md) →
 * tags used by `v_firm_signals.buyer_type`:
 * Relabel/Repack/Specification Developer/Private Label Distributor = 1.0,
 * no Manufacture/Contract Manufacture = 0.7, otherwise 0.2.
 */
export function establishmentTags(types: string[]): string[] {
  const tags = new Set<string>();
  for (const raw of types) {
    const t = raw.toLowerCase();
    if (t.includes("relabel")) tags.add("Relabel");
    if (t.includes("repack")) tags.add("Repack");
    if (t.includes("develop specifications")) tags.add("Specification Developer");
    if (t.includes("private label")) tags.add("Private Label Distributor");
    if (t.includes("contract manufacturer") || t.includes("for another party (contract manufacturer)")) tags.add("Contract Manufacture");
    else if (t.startsWith("manufacture") || t.includes("remanufacture")) tags.add("Manufacture");
    if (t.includes("contract sterilizer") || t.startsWith("sterilize")) tags.add("Sterilizer");
    if (t.includes("export device to the united states")) tags.add("Foreign Exporter");
    if (t.includes("complaint file")) tags.add("Complaint File");
    if (t.includes("reprocess")) tags.add("Reprocessor");
    if (t.includes("initial importer") || t.includes("importer")) tags.add("Importer");
  }
  return [...tags].sort();
}

/** Registration is active when status is 1 and expiry year is this year or later (when given). */
export function registrationActive(statusCode: unknown, expiryYear: unknown, now = new Date()): boolean {
  if (statusCode != null && String(statusCode) !== "1") return false;
  const y = Number(expiryYear);
  return !Number.isFinite(y) || y === 0 || y >= now.getUTCFullYear();
}

const FREEMAIL = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "hotmail.com", "outlook.com", "live.com", "aol.com", "icloud.com", "me.com",
  "msn.com", "comcast.net", "protonmail.com", "proton.me", "gmx.com", "mail.com", "yandex.com", "qq.com", "163.com", "126.com",
  "zoho.com", "att.net", "verizon.net", "sbcglobal.net", "bellsouth.net",
]);

/** Company domain from an email address; null for free-mail providers and junk. */
export function domainFromEmail(email: string | null | undefined): string | null {
  const m = String(email ?? "").trim().toLowerCase().match(/^[^@\s]+@([a-z0-9.-]+\.[a-z]{2,})$/);
  if (!m) return null;
  const d = m[1].replace(/^www\./, "");
  return FREEMAIL.has(d) ? null : d;
}

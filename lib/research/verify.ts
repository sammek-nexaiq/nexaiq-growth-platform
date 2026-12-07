/**
 * Code checks after a research call (CLAUDE.md rule 4): a claim survives only
 * if its quote is a substring of the stated page's text, compared after
 * whitespace, quote-mark and dash normalisation. People must appear on their page.
 */
export function normalizeForMatch(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/…/g, "...")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Same page, ignoring scheme, "www.", trailing slash and fragment. */
export function sameUrl(a: string, b: string): boolean {
  const k = (u: string) => {
    try {
      const x = new URL(u);
      return `${x.hostname.replace(/^www\./, "")}${x.pathname.replace(/\/$/, "")}${x.search}`.toLowerCase();
    } catch {
      return u.trim().toLowerCase();
    }
  };
  return k(a) === k(b);
}

export function quoteFound(quote: string, pageText: string): boolean {
  const q = normalizeForMatch(quote);
  return q.length >= 8 && normalizeForMatch(pageText).includes(q);
}

export type PageText = { url: string; text: string };

export function verifyClaims<C extends { url: string; quote: string }>(claims: C[], pages: PageText[]): { kept: (C & { url: string })[]; dropped: C[] } {
  const kept: (C & { url: string })[] = [];
  const dropped: C[] = [];
  for (const c of claims) {
    const page = pages.find((p) => sameUrl(p.url, c.url));
    if (page && quoteFound(c.quote, page.text)) kept.push({ ...c, url: page.url });
    else dropped.push(c);
  }
  return { kept, dropped };
}

export function verifyPeople<P extends { full_name: string; url: string }>(people: P[], pages: PageText[]): P[] {
  return people.filter((p) => {
    const page = pages.find((x) => sameUrl(x.url, p.url));
    return !!page && p.full_name.trim().length > 3 && normalizeForMatch(page.text).includes(normalizeForMatch(p.full_name));
  });
}

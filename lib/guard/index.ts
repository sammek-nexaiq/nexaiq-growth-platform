/**
 * Pre-send guard (BUILD_PACK §4.2, CLAUDE.md rule 6). Pure code, no model:
 * every outreach or reply draft passes here before it is created in Gmail.
 * The caller stores the result in guard_results.
 *
 * The guard checks the text the model wrote (subject + body). The signature,
 * postal address and unsubscribe line are built by code afterwards and are
 * not counted as links or words.
 */

export type ApprovedClaim = { id: string; text: string; status?: string };

export type GuardConfig = {
  approved_claims: ApprovedClaim[];
  never_name: string[];
  banned_phrases: string[];
  /** Hosts a link may point to (and their subdomains). */
  allowed_hosts: string[];
};

export type GuardInput = {
  kind: "outreach" | "reply";
  to: string;
  subject: string;
  body: string;
  tenant_claim_ids: string[];
  /** Outreach only: the contact's email_status. */
  contact_status?: string;
  /** Suppression rows matching the recipient's address or domain. */
  suppressions: { kind: "email" | "domain"; value: string }[];
  /** Step 1 must cite a verified research claim of this firm: false when it does not. */
  fact_claim_ok?: boolean;
  /** Drafts already created in this mailbox today, and the mailbox's cap. */
  sent_today: number;
  daily_cap: number;
};

export type GuardRule =
  | "suppressed"
  | "contact_not_verified"
  | "template_tokens"
  | "banned_phrase"
  | "never_name"
  | "too_many_links"
  | "link_not_allowed"
  | "body_too_long"
  | "subject_too_long"
  | "empty"
  | "unapproved_claim"
  | "unsupported_regulatory_claim"
  | "fact_claim"
  | "daily_cap";

export type GuardFailure = { rule: GuardRule; detail: string };
export type GuardResult = { passed: boolean; failures: GuardFailure[]; /** Only the daily cap failed: try again tomorrow. */ deferOnly: boolean };

export const MAX_BODY_WORDS = 120;
export const MAX_SUBJECT_CHARS = 70;

/** Approved means the claim's document has been checked: status "approved". */
export function approvedClaims(claims: ApprovedClaim[]): ApprovedClaim[] {
  return claims.filter((c) => c.status === "approved" && !/^TO_[A-Z_]+/.test(c.text));
}

const isPlaceholder = (s: string) => /^TO_[A-Z_]+/.test(s.trim());
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function wordCount(text: string): number {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>()"']+/gi;

export function linksIn(text: string): string[] {
  return [...text.matchAll(URL_RE)].map((m) => m[0].replace(/[.,;:!?]+$/, ""));
}

function hostOf(link: string): string | null {
  try {
    return new URL(/^https?:\/\//i.test(link) ? link : `https://${link}`).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

export function hostAllowed(host: string, allowed: string[]): boolean {
  return allowed.some((a) => {
    const h = a.toLowerCase().replace(/^www\./, "");
    return host === h || host.endsWith(`.${h}`);
  });
}

/**
 * Regulatory keywords. A keyword in the email needs a cited, approved claim
 * whose own text matches the same pattern (so "ISO 13485 certified" covers
 * "ISO", "13485" and "certified", but nothing covers "FDA approved").
 */
export const REGULATORY_KEYWORDS: { label: string; re: RegExp }[] = [
  { label: "FDA", re: /\bFDA\b/i },
  { label: "ISO", re: /\bISO\b/ },
  { label: "13485", re: /\b13485\b/ },
  { label: "CE", re: /\bCE\b/ },
  { label: "MDR", re: /\bMDR\b/ },
  { label: "510(k)", re: /\b510\s*\(?k\)?/i },
  { label: "registered", re: /\bregist(?:er|ered|ration)\b/i },
  { label: "certified", re: /\bcertif(?:ied|ication|icate|icates)\b/i },
  { label: "approved", re: /\bapprov(?:ed|al)\b/i },
  { label: "cleared", re: /\bclear(?:ed|ance)\b/i },
  { label: "compliant", re: /\bcomplian(?:t|ce)\b/i },
];

export function runGuard(input: GuardInput, cfg: GuardConfig): GuardResult {
  const failures: GuardFailure[] = [];
  const add = (rule: GuardRule, detail: string) => failures.push({ rule, detail });
  const text = `${input.subject}\n${input.body}`;

  // Opt-outs are absolute.
  for (const s of input.suppressions) add("suppressed", `${s.kind} ${s.value}`);

  if (input.kind === "outreach" && input.contact_status !== "verified") add("contact_not_verified", `email status is ${input.contact_status ?? "unknown"}`);

  if (!input.body.trim() || (input.kind === "outreach" && !input.subject.trim())) add("empty", "subject or body is empty");

  // Unfilled template tokens and placeholders.
  const token = text.match(/\{\{|\}\}|\{[a-z_]+\}|\[[^\]\n]{0,40}\]|\bTO_[A-Z_]{3,}/);
  if (token) add("template_tokens", `found "${token[0]}"`);

  const lower = text.toLowerCase();
  for (const p of cfg.banned_phrases.filter((p) => p.trim() && !isPlaceholder(p))) {
    if (lower.includes(p.toLowerCase())) add("banned_phrase", p);
  }
  for (const n of cfg.never_name.filter((n) => n.trim() && !isPlaceholder(n))) {
    if (new RegExp(`(^|[^\\p{L}\\p{N}])${escape(n)}($|[^\\p{L}\\p{N}])`, "iu").test(text)) add("never_name", n);
  }

  // Links: at most one, and only to allowed hosts.
  const links = linksIn(input.body);
  if (links.length > 1) add("too_many_links", `${links.length} links`);
  for (const l of [...links, ...linksIn(input.subject)]) {
    const h = hostOf(l);
    if (!h || !hostAllowed(h, cfg.allowed_hosts)) add("link_not_allowed", l);
  }

  const words = wordCount(input.body);
  if (words > MAX_BODY_WORDS) add("body_too_long", `${words} words`);
  if (input.subject.length > MAX_SUBJECT_CHARS) add("subject_too_long", `${input.subject.length} characters`);

  // Tenant claims: every cited id must exist and be approved.
  const approved = approvedClaims(cfg.approved_claims);
  const byId = new Map(approved.map((c) => [c.id, c]));
  for (const id of input.tenant_claim_ids) {
    if (!byId.has(id)) add("unapproved_claim", id);
  }
  const cited = input.tenant_claim_ids.map((id) => byId.get(id)).filter((c): c is ApprovedClaim => !!c);
  for (const k of REGULATORY_KEYWORDS) {
    if (k.re.test(text) && !cited.some((c) => k.re.test(c.text))) add("unsupported_regulatory_claim", k.label);
  }

  if (input.fact_claim_ok === false) add("fact_claim", "step 1 must use one verified research claim of this firm");

  if (input.daily_cap > 0 && input.sent_today >= input.daily_cap) add("daily_cap", `${input.sent_today}/${input.daily_cap} today`);

  return { passed: failures.length === 0, failures, deferOnly: failures.length > 0 && failures.every((f) => f.rule === "daily_cap") };
}

// ───────────── Recipient office hours ─────────────
export type OfficeHours = { timezone: string; start: string; end: string; days: number[] };

function localParts(d: Date, tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
  return { dow: dow === 0 ? 7 : dow, minutes: +p.hour * 60 + +p.minute };
}

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + (m || 0);
};

export function inOfficeHours(at: Date, oh: OfficeHours): boolean {
  const { dow, minutes } = localParts(at, oh.timezone);
  return oh.days.includes(dow) && minutes >= toMinutes(oh.start) && minutes < toMinutes(oh.end);
}

/**
 * Start of the next window at or after `from` (ISO weekdays, 1 = Monday),
 * found by stepping in 15-minute slots for up to 8 days. Returns `from` when
 * already inside a window.
 */
export function nextOfficeWindow(from: Date, oh: OfficeHours): Date {
  if (inOfficeHours(from, oh)) return from;
  const step = 15 * 60_000;
  let t = new Date(Math.ceil(from.getTime() / step) * step);
  for (let i = 0; i < 8 * 96; i++, t = new Date(t.getTime() + step)) {
    if (inOfficeHours(t, oh)) return t;
  }
  return from;
}

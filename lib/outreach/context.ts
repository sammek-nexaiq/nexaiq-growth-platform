import "server-only";
import { env } from "../env";
import { approvedClaims, type ApprovedClaim, type GuardConfig, type OfficeHours } from "../guard";

/**
 * Sending settings read from tenants.config (never hardcoded, CLAUDE.md rule 1).
 * `missing` lists placeholders that must be filled before any draft is made:
 * a draft with "TO_CONFIRM" as sender or postal address would break CAN-SPAM.
 */
export type OutreachSettings = {
  company: string;
  senderName: string;
  senderTitle: string;
  postalAddress: string;
  positioning: string;
  ask: string;
  claims: ApprovedClaim[];
  proofAssets: { title: string; url: string }[];
  officeHours: OfficeHours;
  followupDays: number[];
  dailyCapStart: number;
  appUrl: string;
  guard: GuardConfig;
  missing: string[];
};

type Cfg = {
  name?: string;
  positioning?: string;
  ask?: string;
  approved_claims?: ApprovedClaim[];
  never_name?: string[];
  banned_phrases?: string[];
  proof_assets?: { title: string; url: string }[];
  sending?: {
    sender_name?: string;
    sender_title?: string;
    postal_address?: string;
    daily_cap_start?: number;
    followup_days?: number[];
    link_allowlist?: string[];
    recipient_office_hours?: { timezone_default?: string; start?: string; end?: string; days?: number[] };
  };
};

const placeholder = (v: unknown) => typeof v !== "string" || !v.trim() || /^TO_[A-Z_]+/.test(v.trim()) || /\bTO_[A-Z_]{3,}/.test(v);
const hostOf = (u: string) => {
  try {
    return new URL(u).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
};

export function outreachSettings(tenantName: string, config: unknown): OutreachSettings {
  const c = (config ?? {}) as Cfg;
  const s = c.sending ?? {};
  const appUrl = (env().NEXT_PUBLIC_APP_URL ?? "https://nexaiq-growth.vercel.app").replace(/\/$/, "");
  const proofAssets = (c.proof_assets ?? []).filter((p) => !placeholder(p.url) && hostOf(p.url));
  const oh = s.recipient_office_hours ?? {};
  const claims = approvedClaims(c.approved_claims ?? []);
  const missing: string[] = [];
  if (placeholder(s.sender_name)) missing.push("sending.sender_name");
  if (placeholder(s.sender_title)) missing.push("sending.sender_title");
  if (placeholder(s.postal_address)) missing.push("sending.postal_address");
  if (placeholder(c.positioning)) missing.push("positioning");
  if (placeholder(c.ask)) missing.push("ask");

  // Links may point only at our own app (the intake link) and the tenant's proof assets.
  const allowed = [hostOf(appUrl), ...proofAssets.map((p) => hostOf(p.url)), ...(s.link_allowlist ?? [])].filter((h): h is string => !!h);
  return {
    company: c.name ?? tenantName,
    senderName: s.sender_name ?? "",
    senderTitle: s.sender_title ?? "",
    postalAddress: s.postal_address ?? "",
    positioning: c.positioning ?? "",
    ask: c.ask ?? "",
    claims,
    proofAssets,
    officeHours: { timezone: oh.timezone_default ?? "America/New_York", start: oh.start ?? "08:30", end: oh.end ?? "16:30", days: oh.days ?? [1, 2, 3, 4] },
    followupDays: s.followup_days?.length ? s.followup_days : [4, 10],
    dailyCapStart: s.daily_cap_start ?? 10,
    appUrl,
    guard: { approved_claims: claims, never_name: c.never_name ?? [], banned_phrases: c.banned_phrases ?? [], allowed_hosts: [...new Set(allowed)] },
    missing,
  };
}

export const intakeLink = (s: OutreachSettings, slug: string, token: string) => `${s.appUrl}/rfq/${slug}?t=${token}`;
export const unsubscribeLink = (s: OutreachSettings, token: string) => `${s.appUrl}/u/${token}`;

/** Code-built signature: sender, company, postal address and the opt-out line (CAN-SPAM). */
export function signature(s: OutreachSettings, unsubscribeToken: string | null): string {
  return [
    "",
    "--",
    s.senderName,
    `${s.senderTitle}, ${s.company}`,
    s.postalAddress,
    // Cold outreach carries the opt-out line; a reply to a buyer's own request does not need one.
    ...(unsubscribeToken ? [`Not relevant? Reply "unsubscribe" or open ${unsubscribeLink(s, unsubscribeToken)} and we will not write again.`] : []),
  ].join("\n");
}

/** Tenant facts for the writer and drafter, sent as a cached system block. */
export function tenantContext(s: OutreachSettings, lessons: string[]): string {
  return [
    `Sender: ${s.senderName}, ${s.senderTitle}, ${s.company}.`,
    `Positioning: ${s.positioning}`,
    `Approved claims:\n${s.claims.map((c) => `- [${c.id}] ${c.text}`).join("\n") || "- none"}`,
    `Proof assets:\n${s.proofAssets.map((p) => `- ${p.title}: ${p.url}`).join("\n") || "- none"}`,
    `Tone lessons:\n${lessons.map((l) => `- ${l}`).join("\n") || "- none"}`,
  ].join("\n");
}

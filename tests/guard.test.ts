/** Pre-send guard (BUILD_PACK §4.2): one test per rule, plus office hours. */
import { describe, expect, it } from "vitest";
import { inOfficeHours, nextOfficeWindow, runGuard, type GuardConfig, type GuardInput } from "@/lib/guard";

const cfg: GuardConfig = {
  approved_claims: [
    { id: "iso13485", text: "ISO 13485 certified", status: "approved" },
    { id: "fda_registered", text: "FDA-registered establishment", status: "approved" },
    { id: "ce_mdr", text: "CE marking under EU MDR", status: "to_confirm" },
  ],
  never_name: ["Sklar", "TO_ADD all current customers"],
  banned_phrases: ["I hope this finds you well", "best in class"],
  allowed_hosts: ["nexaiq-growth.vercel.app", "meditec.example"],
};

const ok: GuardInput = {
  kind: "outreach",
  to: "jane@acme.test",
  subject: "Second source for your speculum line",
  body: "Hi Jane, I saw Acme launched a new speculum range this year. We are an ISO 13485 certified maker of gynaecology instruments. Send us your specification for a free feasibility check: https://nexaiq-growth.vercel.app/rfq/meditec?t=abc",
  tenant_claim_ids: ["iso13485"],
  contact_status: "verified",
  suppressions: [],
  fact_claim_ok: true,
  sent_today: 0,
  daily_cap: 10,
};
const rules = (i: Partial<GuardInput>) => runGuard({ ...ok, ...i }, cfg).failures.map((f) => f.rule);

describe("guard", () => {
  it("passes a clean draft", () => {
    expect(runGuard(ok, cfg)).toEqual({ passed: true, failures: [], deferOnly: false });
  });
  it("suppressed: address or domain", () => {
    expect(rules({ suppressions: [{ kind: "domain", value: "acme.test" }] })).toEqual(["suppressed"]);
  });
  it("contact_not_verified", () => {
    expect(rules({ contact_status: "risky" })).toEqual(["contact_not_verified"]);
    expect(rules({ kind: "reply", contact_status: undefined })).toEqual([]); // replies go to people who wrote to us
  });
  it("template_tokens: {{ }}, [brackets], TO_ placeholders", () => {
    expect(rules({ body: ok.body + " {{first_name}}" })).toContain("template_tokens");
    expect(rules({ body: ok.body + " [Company]" })).toContain("template_tokens");
    expect(rules({ subject: "Hello TO_CONFIRM" })).toContain("template_tokens");
  });
  it("banned_phrase (case-insensitive), placeholders ignored", () => {
    expect(rules({ body: "i hope this finds you well. " + ok.body })).toEqual(["banned_phrase"]);
  });
  it("never_name: whole word, placeholders ignored", () => {
    expect(rules({ body: ok.body + " We also make for Sklar." })).toEqual(["never_name"]);
    expect(rules({ body: ok.body.replace("Jane", "Sklarson") })).toEqual([]);
  });
  it("too_many_links", () => {
    expect(rules({ body: ok.body + " and https://meditec.example/catalogue" })).toEqual(["too_many_links"]);
  });
  it("link_not_allowed", () => {
    expect(rules({ body: ok.body.replace("https://nexaiq-growth.vercel.app/rfq/meditec?t=abc", "https://evil.example/x") })).toEqual(["link_not_allowed"]);
    expect(rules({ body: ok.body.replace("https://nexaiq-growth.vercel.app/rfq/meditec?t=abc", "www.other.test") })).toEqual(["link_not_allowed"]);
  });
  it("body_too_long (over 120 words)", () => {
    expect(rules({ body: ok.body + " word".repeat(100) })).toEqual(["body_too_long"]);
  });
  it("subject_too_long (over 70 characters)", () => {
    expect(rules({ subject: "x".repeat(71) })).toEqual(["subject_too_long"]);
  });
  it("empty", () => {
    expect(rules({ subject: " " })).toContain("empty");
  });
  it("unapproved_claim: unknown or not yet approved id", () => {
    expect(rules({ tenant_claim_ids: ["iso13485", "made_up"] })).toEqual(["unapproved_claim"]);
    expect(rules({ tenant_claim_ids: ["iso13485", "ce_mdr"] })).toEqual(["unapproved_claim"]);
  });
  it("unsupported_regulatory_claim: keyword without a cited approved claim", () => {
    expect(rules({ tenant_claim_ids: [] })).toEqual(expect.arrayContaining(["unsupported_regulatory_claim"]));
    expect(rules({ body: ok.body + " Our devices are FDA approved." })).toEqual(["unsupported_regulatory_claim", "unsupported_regulatory_claim"]);
    expect(rules({ body: ok.body + " We are FDA registered.", tenant_claim_ids: ["iso13485", "fda_registered"] })).toEqual([]);
    expect(rules({ body: ok.body + " CE marked.", tenant_claim_ids: ["iso13485"] })).toEqual(["unsupported_regulatory_claim"]);
  });
  it("fact_claim: step 1 without a verified research claim", () => {
    expect(rules({ fact_claim_ok: false })).toEqual(["fact_claim"]);
  });
  it("daily_cap: reached → defer only", () => {
    const r = runGuard({ ...ok, sent_today: 10 }, cfg);
    expect(r.failures.map((f) => f.rule)).toEqual(["daily_cap"]);
    expect(r.deferOnly).toBe(true);
    expect(runGuard({ ...ok, sent_today: 10, contact_status: "guess" }, cfg).deferOnly).toBe(false);
  });
});

describe("office hours", () => {
  const oh = { timezone: "America/New_York", start: "08:30", end: "16:30", days: [1, 2, 3, 4] };
  it("knows the window in the recipient's time zone", () => {
    expect(inOfficeHours(new Date("2026-12-08T15:00:00Z"), oh)).toBe(true); // Tue 10:00 New York
    expect(inOfficeHours(new Date("2026-12-08T22:00:00Z"), oh)).toBe(false); // Tue 17:00
    expect(inOfficeHours(new Date("2026-12-11T15:00:00Z"), oh)).toBe(false); // Friday
  });
  it("finds the next window", () => {
    expect(nextOfficeWindow(new Date("2026-12-10T22:00:00Z"), oh).toISOString()).toBe("2026-12-14T13:30:00.000Z"); // Thu evening → Mon 08:30 EST
    const inside = new Date("2026-12-08T15:00:00Z");
    expect(nextOfficeWindow(inside, oh)).toBe(inside);
  });
});

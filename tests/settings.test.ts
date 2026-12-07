import { describe, expect, it } from "vitest";
import { checkConfig } from "@/lib/tenant/settings";
import { FORBIDDEN_LESSON } from "@/lib/lessons/reflect";

const current = {
  slug: "acme",
  name: "Acme",
  scoring: { weights_v1: { a: 1 }, tier_a_size: 50, tier_a_min_score: 0 },
  capabilities: { product_codes: [] },
  sending: { sender_name: "TO_CONFIRM" },
};

describe("settings config editor", () => {
  it("accepts a valid edit and lists changed sections", () => {
    const next = { ...current, sending: { sender_name: "Asha" }, radar: { enabled: true } };
    expect(checkConfig(JSON.stringify(next), current)).toEqual({ ok: true, config: next, changed: ["radar", "sending"] });
  });
  it("refuses bad JSON, schema failures and slug changes", () => {
    expect(checkConfig("{nope", current)).toMatchObject({ ok: false, error: expect.stringMatching(/^not valid JSON/) });
    expect(checkConfig("[]", current)).toMatchObject({ ok: false, error: "config must be a JSON object" });
    expect(checkConfig(JSON.stringify({ ...current, budget: { monthly_ai_usd_cap: -1 } }), current)).toMatchObject({ ok: false, error: expect.stringMatching(/^budget\.monthly_ai_usd_cap/) });
    expect(checkConfig(JSON.stringify({ ...current, slug: "other" }), current)).toEqual({ ok: false, error: "slug cannot be changed here" });
    expect(checkConfig("x".repeat(200_001), current)).toEqual({ ok: false, error: "config is too large" });
  });
});

describe("lesson filter", () => {
  it.each([
    ["Mention our FDA registration early.", true],
    ["Offer a 10% discount.", true],
    ["Say we can make implants.", true],
    ["Say we are ISO certified.", true],
    ["Open with the buyer's product line.", false],
    ["Use the contact's first name only.", false],
  ])("%s → forbidden %s", (text, bad) => expect(FORBIDDEN_LESSON.test(text)).toBe(bad));
});

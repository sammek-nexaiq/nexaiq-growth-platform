import { describe, expect, it } from "vitest";
import { automationEnabled } from "@/lib/tenant/automation";

describe("automationEnabled", () => {
  it("is on only when the config flag is exactly true", () => {
    expect(automationEnabled({ automation: { discovery: true } }, "discovery")).toBe(true);
    expect(automationEnabled({ automation: { discovery: "true" } }, "discovery")).toBe(false);
    expect(automationEnabled({ automation: {} }, "discovery")).toBe(false);
    expect(automationEnabled({}, "discovery")).toBe(false);
    expect(automationEnabled(null, "discovery")).toBe(false);
  });
});

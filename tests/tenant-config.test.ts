import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isPlaceholder, realProductCodes, tenantConfigSchema } from "@/lib/tenant/config";

describe("tenant config", () => {
  const raw = JSON.parse(readFileSync("config/meditec.tenant.json", "utf8"));

  it("MediTEC config parses", () => {
    const cfg = tenantConfigSchema.parse(raw);
    expect(cfg.slug).toBe("meditec");
    expect(cfg.scoring.weights_v1).toEqual({ overlap: 35, buyer_type: 30, activity: 15, brands: 10, market: 10 });
  });

  it("drops placeholder product codes", () => {
    const cfg = tenantConfigSchema.parse(raw);
    expect(realProductCodes(cfg)).toHaveLength(18); // MediTEC's FDA-listed codes
    expect(realProductCodes(cfg).every((c) => /^[A-Z]{3}$/.test(c.product_code))).toBe(true);
    const withCodes = tenantConfigSchema.parse({
      ...raw,
      capabilities: { ...raw.capabilities, product_codes: [{ product_code: "FMF", strength: 1 }, { product_code: "TO_FILL", strength: 1 }] },
    });
    expect(realProductCodes(withCodes).map((c) => c.product_code)).toEqual(["FMF"]);
  });

  it("detects placeholders", () => {
    expect(isPlaceholder("TO_CONFIRM e.g. EtO")).toBe(true);
    expect(isPlaceholder("approved")).toBe(false);
  });
});

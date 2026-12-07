import { describe, expect, it } from "vitest";
import { establishmentTags, normalizeName, registrationActive } from "@/lib/discovery/normalize";
import { assignTiers, buyerTypeLabel, reasonsText, weightedScore } from "@/lib/discovery/score";
import { recordKey, trimRegistration, trimUdi } from "@/lib/discovery/ingest";
import { searchFor } from "@/lib/connectors/openfda";

describe("normalizeName", () => {
  it("drops case, punctuation, accents and legal suffixes", () => {
    expect(normalizeName("ACME Medical, Inc.")).toBe("acme medical");
    expect(normalizeName("Société Générale S.A.")).toBe("societe generale");
    expect(normalizeName("Smith & Nephew PLC")).toBe("smith and nephew");
    expect(normalizeName("The Acme Co.")).toBe("acme");
  });
});

describe("establishmentTags (openFDA strings confirmed live)", () => {
  it("maps registration strings to the view's tags", () => {
    expect(establishmentTags(["Repack or Relabel Medical Device", "Manufacture Medical Device"])).toEqual(["Manufacture", "Relabel", "Repack"]);
    expect(establishmentTags(["Develop Specifications But Do Not Manufacture At This Facility"])).toEqual(["Specification Developer"]);
    expect(establishmentTags(["Manufacture Medical Device for Another Party (Contract Manufacturer)"])).toEqual(["Contract Manufacture"]);
    expect(establishmentTags(["Export Device to the United States But Perform No Other Operation on Device"])).toEqual(["Foreign Exporter"]);
  });
});

describe("registrationActive", () => {
  const now = new Date("2026-12-07");
  it("needs status 1 and an unexpired year", () => {
    expect(registrationActive("1", "2027", now)).toBe(true);
    expect(registrationActive("1", "2025", now)).toBe(false);
    expect(registrationActive("5", "2027", now)).toBe(false);
    expect(registrationActive(undefined, undefined, now)).toBe(true);
  });
});

describe("scoring", () => {
  const w = { overlap: 35, buyer_type: 30, activity: 15, brands: 10, market: 10 };
  it("computes 100 × Σ(w·s)/Σw", () => {
    expect(weightedScore({ overlap: 1, buyer_type: 1, activity: 1, brands: 1, market: 1 }, w)).toBe(100);
    expect(weightedScore({ overlap: 0.5, buyer_type: 1, activity: 0, brands: 0, market: 1 }, w)).toBe(57.5);
    expect(weightedScore({ overlap: 1, buyer_type: 1, activity: 1, brands: 1, market: 1 }, {})).toBe(0);
  });
  it("tiers: A = top N with score ≥ min, B = next 100, C = rest", () => {
    const rows = Array.from({ length: 160 }, (_, i) => ({ score: 100 - i * 0.5 }));
    const t = assignTiers(rows, 50, 60);
    expect(t.filter((r) => r.tier === "A")).toHaveLength(50);
    expect(t.filter((r) => r.tier === "B")).toHaveLength(100);
    expect(t.filter((r) => r.tier === "C")).toHaveLength(10);
    const low = assignTiers([{ score: 59 }, { score: 61 }], 50, 60);
    expect(low.map((r) => r.tier)).toEqual(["A", "B"]);
  });
  it("writes reasons from signals", () => {
    expect(buyerTypeLabel(["Relabel"], 1)).toBe("Relabeler/repackager");
    expect(buyerTypeLabel([], 0.7)).toBe("Own-brand labeler, no manufacturing listed");
    expect(
      reasonsText({ tags: ["Relabel"], buyerType: 1, matched: 12, nCodes: 14, newListings: 3, nBrands: 1, country: "US", tenantName: "MediTEC Devices" }),
    ).toBe("Relabeler/repackager; 12 of 14 listed codes are codes MediTEC Devices makes; 3 new listings since 2024; 1 brand in UDI; US");
  });
});

describe("openFDA helpers", () => {
  it("builds the OR search openFDA accepts", () => {
    expect(searchFor("product_code", ["HCY", "KDQ"])).toBe('product_code:("HCY"+"KDQ")');
  });
  it("keys and trims records", () => {
    expect(recordKey("510k", { k_number: "K123" })).toBe("K123");
    expect(recordKey("udi", { public_device_record_key: "abc" })).toBe("abc");
    expect(recordKey("registrationlisting", { registration: { registration_number: "99" } })).toMatch(/^99:[0-9a-f]{16}$/);
    const reg = trimRegistration({
      establishment_type: ["Manufacture Medical Device"], proprietary_name: ["X"],
      registration: { registration_number: "1", fei_number: "2", name: "A", us_agent: { email_address: "x@y" }, owner_operator: { owner_operator_number: "9", firm_name: "A", official_correspondent: {} } },
      products: [{ product_code: "HCY", created_date: "2024-01-01", openfda: { device_name: "x" } }],
    });
    expect(JSON.stringify(reg)).not.toContain("us_agent");
    expect(reg.products).toEqual([{ product_code: "HCY", created_date: "2024-01-01" }]);
    expect(
      trimUdi({ brand_name: "B", company_name: "C", identifiers: [1], product_codes: [{ code: "HCY", name: "n", openfda: {} }], customer_contacts: [{ phone: "1", email: "a@c.com" }, { phone: "2" }] }),
    ).toEqual({ brand_name: "B", company_name: "C", product_codes: [{ code: "HCY", name: "n" }], customer_contacts: [{ email: "a@c.com" }] });
  });
});

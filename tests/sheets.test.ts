import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { jwtAssertion, parseServiceAccount } from "@/lib/connectors/sheets";

describe("sheets service account", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const sa = { client_email: "mirror@proj.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };

  it("signs an RS256 jwt-bearer assertion for the spreadsheets scope", () => {
    const jwt = jwtAssertion(sa, 1_000);
    const [h, c, sig] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    expect(JSON.parse(Buffer.from(c, "base64url").toString())).toEqual({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/spreadsheets",
      aud: "https://oauth2.googleapis.com/token",
      iat: 1_000,
      exp: 4_600,
    });
    expect(createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(sig, "base64url"))).toBe(true);
  });

  it("reads the key as raw JSON or base64", () => {
    for (const raw of [JSON.stringify(sa), Buffer.from(JSON.stringify(sa)).toString("base64")]) expect(parseServiceAccount(raw)?.client_email).toBe(sa.client_email);
    expect(parseServiceAccount(JSON.stringify({ client_email: "x" }))).toBeNull();
  });
});

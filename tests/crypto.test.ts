import { describe, expect, it } from "vitest";
import { decrypt, encrypt, generateKey, loadKey, signValue, verifySigned } from "@/lib/crypto";

describe("crypto (AES-256-GCM)", () => {
  const key = loadKey(generateKey());

  it("round-trips", () => {
    const secret = JSON.stringify({ refresh_token: "1//abc", scope: "gmail.compose" });
    expect(decrypt(encrypt(secret, key), key)).toBe(secret);
  });

  it("uses a fresh IV each time", () => {
    expect(encrypt("same", key).equals(encrypt("same", key))).toBe(false);
  });

  it("rejects tampered ciphertext", () => {
    const buf = encrypt("hello", key);
    buf[buf.length - 1] ^= 0xff;
    expect(() => decrypt(buf, key)).toThrow();
  });

  it("rejects the wrong key", () => {
    expect(() => decrypt(encrypt("hello", key), loadKey(generateKey()))).toThrow();
  });

  it("requires a 32-byte key", () => {
    expect(() => loadKey(Buffer.alloc(16).toString("base64"))).toThrow(/32 bytes/);
    expect(() => loadKey("")).toThrow(/not set/);
  });

  it("signs short-lived values (OAuth state) and rejects tampering", () => {
    const signed = signValue("tenant:user:nonce:123", key);
    expect(verifySigned(signed, key)).toBe("tenant:user:nonce:123");
    expect(verifySigned(signed.replace("tenant", "tenanX"), key)).toBeNull();
    expect(verifySigned(signed, loadKey(generateKey()))).toBeNull();
    expect(verifySigned("nodot", key)).toBeNull();
  });
});

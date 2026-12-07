import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM for secrets at rest (OAuth tokens).
 * Layout of the output buffer: version(1) | iv(12) | tag(16) | ciphertext.
 * The key is 32 bytes, base64-encoded in ENCRYPTION_KEY.
 */
const VERSION = 1;
const IV_LEN = 12;
const TAG_LEN = 16;

export function loadKey(b64: string | undefined = process.env.ENCRYPTION_KEY): Buffer {
  if (!b64) throw new Error("ENCRYPTION_KEY is not set");
  const key = Buffer.from(b64, "base64");
  if (key.length !== 32) throw new Error("ENCRYPTION_KEY must decode to 32 bytes");
  return key;
}

export function encrypt(plaintext: string, key: Buffer = loadKey()): Buffer {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from([VERSION]), iv, tag, ct]);
}

export function decrypt(payload: Buffer, key: Buffer = loadKey()): string {
  if (payload.length < 1 + IV_LEN + TAG_LEN) throw new Error("ciphertext too short");
  if (payload[0] !== VERSION) throw new Error("unknown ciphertext version");
  const iv = payload.subarray(1, 1 + IV_LEN);
  const tag = payload.subarray(1 + IV_LEN, 1 + IV_LEN + TAG_LEN);
  const ct = payload.subarray(1 + IV_LEN + TAG_LEN);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
}

export function generateKey(): string {
  return randomBytes(32).toString("base64");
}

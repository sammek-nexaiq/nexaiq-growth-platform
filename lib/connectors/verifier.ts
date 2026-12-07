import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "../env";
import { fetchWithRetry } from "./http";

/**
 * Single-address email verification (BUILD_PACK §6): Reoon or ZeroBounce,
 * chosen by VERIFIER_PROVIDER with VERIFIER_API_KEY. Provider statuses map to
 * verified | risky | invalid. With no provider configured the result is
 * `guess` (never verified), so nothing reaches outreach unverified.
 * Endpoints and status strings: VERIFY against the provider docs before going live.
 */
export type EmailStatus = "verified" | "risky" | "guess" | "invalid";
export type VerifyResult = { status: EmailStatus; provider: string; raw: string };

const MAP: Record<string, EmailStatus> = {
  // Reoon
  safe: "verified", valid: "verified",
  catch_all: "risky", "catch-all": "risky", role_account: "risky", inbox_full: "risky", unknown: "risky",
  invalid: "invalid", disabled: "invalid", disposable: "invalid", spamtrap: "invalid", abuse: "invalid", do_not_mail: "invalid",
};

export function mapStatus(raw: string): EmailStatus {
  return MAP[raw.toLowerCase().trim()] ?? "risky";
}

export function verifierConfigured(): boolean {
  return env().CONNECTOR_MODE === "fixture" || (!!process.env.VERIFIER_API_KEY && !!process.env.VERIFIER_PROVIDER);
}

export async function verifyEmail(email: string, signal?: AbortSignal): Promise<VerifyResult> {
  if (env().CONNECTOR_MODE === "fixture") {
    const table = JSON.parse(readFileSync(join(process.cwd(), "tests", "fixtures", "verifier.json"), "utf8")) as Record<string, string>;
    const raw = table[email.toLowerCase()] ?? "invalid";
    return { status: mapStatus(raw), provider: "fixture", raw };
  }
  const provider = process.env.VERIFIER_PROVIDER;
  const key = process.env.VERIFIER_API_KEY;
  if (!provider || !key) return { status: "guess", provider: "none", raw: "no verifier configured" };

  const e = encodeURIComponent(email);
  const k = encodeURIComponent(key);
  const url =
    provider === "reoon"
      ? `https://emailverifier.reoon.com/api/v1/verify?email=${e}&key=${k}&mode=power`
      : provider === "zerobounce"
        ? `https://api.zerobounce.net/v2/validate?api_key=${k}&email=${e}`
        : null;
  if (!url) throw new Error(`unknown VERIFIER_PROVIDER ${provider}`);
  const res = await fetchWithRetry(url, { timeoutMs: 30_000, retries: 2, signal });
  const body = (await res.json()) as { status?: string };
  const raw = String(body.status ?? "unknown");
  return { status: mapStatus(raw), provider, raw };
}

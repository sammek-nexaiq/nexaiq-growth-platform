import "server-only";
import { env } from "../env";
import { fetchWithRetry } from "./http";

/**
 * Cloudflare Turnstile siteverify (BUILD_PACK §6), on intake submit.
 * Without keys the documented always-pass test keys are used, so the form
 * works before the real keys are set: set them before the form is public.
 */
export const TEST_SITE_KEY = "1x00000000000000000000AA";
export const TEST_SECRET_KEY = "1x0000000000000000000000000000000AA";

export const turnstileSiteKey = () => env().NEXT_PUBLIC_TURNSTILE_SITE_KEY || TEST_SITE_KEY;
export const turnstileUsingTestKeys = () => !env().TURNSTILE_SECRET_KEY;

export async function verifyTurnstile(token: string, ip?: string | null): Promise<boolean> {
  if (env().CONNECTOR_MODE === "fixture") return token.length > 0;
  if (!token) return false;
  const res = await fetchWithRetry("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ secret: env().TURNSTILE_SECRET_KEY || TEST_SECRET_KEY, response: token, ...(ip ? { remoteip: ip } : {}) }),
    retries: 1,
    timeoutMs: 8_000,
  });
  return ((await res.json()) as { success?: boolean }).success === true;
}

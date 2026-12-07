import "server-only";
import { env } from "../env";
import { fetchWithRetry } from "./http";

/**
 * Gmail OAuth (BUILD_PACK §6): an Internal app in the tenant's own Google
 * Workspace project. Offline access, so we get a refresh token to store
 * encrypted (lib/crypto). Scopes: compose (create drafts) and readonly.
 */
export const GMAIL_SCOPES = ["https://www.googleapis.com/auth/gmail.compose", "https://www.googleapis.com/auth/gmail.readonly"];

export function gmailConfigured(): boolean {
  return !!env().GOOGLE_CLIENT_ID && !!env().GOOGLE_CLIENT_SECRET && !!env().ENCRYPTION_KEY;
}

export function authUrl(state: string, redirectUri: string): string {
  const q = new URLSearchParams({
    client_id: env().GOOGLE_CLIENT_ID ?? "",
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

export async function exchangeCode(code: string, redirectUri: string): Promise<{ refreshToken: string; accessToken: string }> {
  const res = await fetchWithRetry("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: env().GOOGLE_CLIENT_ID ?? "", client_secret: env().GOOGLE_CLIENT_SECRET ?? "", redirect_uri: redirectUri, grant_type: "authorization_code" }),
    passStatuses: [400, 401],
    retries: 1,
    timeoutMs: 10_000,
  });
  const json = (await res.json()) as { refresh_token?: string; access_token?: string; error?: string };
  if (!res.ok || !json.access_token) throw new Error(`Google token exchange failed: ${json.error ?? res.status}`);
  if (!json.refresh_token) throw new Error("Google returned no refresh token; remove the app's access in the Google account and connect again");
  return { refreshToken: json.refresh_token, accessToken: json.access_token };
}

/** The mailbox address the token belongs to. */
export async function profileEmail(accessToken: string): Promise<string> {
  const res = await fetchWithRetry("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { authorization: `Bearer ${accessToken}` }, retries: 1, timeoutMs: 10_000 });
  return ((await res.json()) as { emailAddress: string }).emailAddress.toLowerCase();
}

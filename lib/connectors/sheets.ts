import "server-only";
import { createSign } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "../env";
import { fetchWithRetry } from "./http";

/**
 * Google Sheets (BUILD_PACK §6): a service account with access to one sheet,
 * plain REST (no googleapis package). Each mirror replaces a tab's contents.
 * Fixture mode writes .outbox/sheets/<spreadsheetId>.json instead.
 */
type ServiceAccount = { client_email: string; private_key: string };
export type Tabs = Record<string, (string | number | null)[][]>;

const b64url = (s: string | Buffer) => Buffer.from(s).toString("base64url");

export function serviceAccount(): ServiceAccount | null {
  const raw = env().GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON;
  return raw ? parseServiceAccount(raw) : null;
}

/** The key file as raw JSON or base64 (.env.example documents base64). */
export function parseServiceAccount(raw: string): ServiceAccount | null {
  const text = raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
  const sa = JSON.parse(text) as ServiceAccount;
  return sa.client_email && sa.private_key ? sa : null;
}

/** Signed JWT assertion for the OAuth jwt-bearer grant. */
export function jwtAssertion(sa: ServiceAccount, now = Math.floor(Date.now() / 1000)): string {
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/spreadsheets", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const sig = createSign("RSA-SHA256").update(`${head}.${claims}`).sign(sa.private_key);
  return `${head}.${claims}.${b64url(sig)}`;
}

async function token(sa: ServiceAccount): Promise<string> {
  const res = await fetchWithRetry("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwtAssertion(sa) }),
    retries: 2,
  });
  return ((await res.json()) as { access_token: string }).access_token;
}

export async function writeTabs(spreadsheetId: string, tabs: Tabs, signal?: AbortSignal): Promise<{ tabs: number; rows: number }> {
  const rows = Object.values(tabs).reduce((n, t) => n + t.length, 0);
  if (env().CONNECTOR_MODE === "fixture") {
    const dir = join(process.cwd(), ".outbox", "sheets");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${spreadsheetId}.json`), JSON.stringify(tabs, null, 1));
    return { tabs: Object.keys(tabs).length, rows };
  }
  const sa = serviceAccount();
  if (!sa) throw new Error("GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON is not set");
  const auth = { authorization: `Bearer ${await token(sa)}`, "content-type": "application/json" };
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}`;

  // Add missing tabs.
  const meta = (await (await fetchWithRetry(`${base}?fields=sheets.properties.title`, { headers: auth, signal })).json()) as { sheets: { properties: { title: string } }[] };
  const have = new Set(meta.sheets.map((s) => s.properties.title));
  const add = Object.keys(tabs).filter((t) => !have.has(t));
  if (add.length) {
    await fetchWithRetry(`${base}:batchUpdate`, { method: "POST", headers: auth, signal, body: JSON.stringify({ requests: add.map((title) => ({ addSheet: { properties: { title } } })) }) });
  }
  const names = Object.keys(tabs);
  await fetchWithRetry(`${base}/values:batchClear`, { method: "POST", headers: auth, signal, body: JSON.stringify({ ranges: names.map((n) => `'${n}'`) }) });
  await fetchWithRetry(`${base}/values:batchUpdate`, {
    method: "POST",
    headers: auth,
    signal,
    body: JSON.stringify({ valueInputOption: "RAW", data: names.map((n) => ({ range: `'${n}'!A1`, values: tabs[n] })) }),
  });
  return { tabs: names.length, rows };
}

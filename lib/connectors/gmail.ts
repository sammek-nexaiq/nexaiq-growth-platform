import "server-only";
import { env } from "../env";
import { fetchWithRetry } from "./http";

/**
 * Gmail (BUILD_PACK §6), plain REST. Scopes gmail.compose + gmail.readonly.
 * This module can create, read and delete drafts and read mail. It has no way
 * to send: a MediTEC person sends every email from Gmail (CLAUDE.md rule 2).
 */
export type GmailMessage = {
  id: string;
  threadId: string;
  labelIds: string[];
  historyId?: string;
  internalDate: number;
  from: string;
  to: string;
  subject: string;
  messageIdHeader: string | null;
  text: string;
};

export type HistoryResult = { messages: { id: string; threadId: string }[]; historyId: string } | { expired: true };

export interface GmailClient {
  profile(): Promise<{ emailAddress: string; historyId: string }>;
  createDraft(raw: string, threadId?: string | null): Promise<{ draftId: string; messageId: string; threadId: string }>;
  /** null when the draft no longer exists (sent or deleted by a person). */
  getDraft(draftId: string): Promise<{ messageId: string } | null>;
  deleteDraft(draftId: string): Promise<void>;
  getThread(threadId: string): Promise<GmailMessage[]>;
  getMessage(id: string): Promise<GmailMessage | null>;
  history(startHistoryId: string): Promise<HistoryResult>;
}

// ───────────── MIME ─────────────
const b64url = (s: string | Buffer) => Buffer.from(s).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** RFC 2047 for non-ASCII header values. */
function encodeHeader(v: string): string {
  const clean = v.replace(/[\r\n]+/g, " ");
  return /^[\x20-\x7e]*$/.test(clean) ? clean : `=?UTF-8?B?${Buffer.from(clean).toString("base64")}?=`;
}

export type MimeInput = {
  from: string;
  to: string;
  subject: string;
  body: string;
  inReplyTo?: string | null;
  references?: string | null;
  /** Cold outreach only; omitted on answers to a buyer's own request. */
  listUnsubscribeUrl?: string | null;
  listUnsubscribeMailto?: string | null;
};

/** A plain-text email as a base64url RFC 822 message, ready for drafts.create. */
export function buildMime(m: MimeInput): string {
  const unsub = m.listUnsubscribeUrl
    ? [`<${m.listUnsubscribeUrl}>`, m.listUnsubscribeMailto ? `<mailto:${m.listUnsubscribeMailto}?subject=unsubscribe>` : null].filter(Boolean).join(", ")
    : null;
  const headers = [
    `From: ${encodeHeader(m.from)}`,
    `To: ${encodeHeader(m.to)}`,
    `Subject: ${encodeHeader(m.subject)}`,
    m.inReplyTo ? `In-Reply-To: ${m.inReplyTo}` : null,
    m.references ? `References: ${m.references}` : null,
    unsub ? `List-Unsubscribe: ${unsub}` : null,
    unsub ? "List-Unsubscribe-Post: List-Unsubscribe=One-Click" : null,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
  ].filter(Boolean);
  const body = Buffer.from(m.body.replace(/\r?\n/g, "\r\n")).toString("base64").replace(/(.{76})/g, "$1\r\n");
  return b64url(`${headers.join("\r\n")}\r\n\r\n${body}`);
}

/** Decode a base64url MIME message back to headers and text (tests and the fake). */
export function parseMime(raw: string): { headers: Record<string, string>; text: string } {
  const src = Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  const [head, ...rest] = src.split("\r\n\r\n");
  const headers: Record<string, string> = {};
  for (const line of head.split("\r\n")) {
    const i = line.indexOf(":");
    if (i > 0) headers[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim();
  }
  const bodyRaw = rest.join("\r\n\r\n");
  const text = /base64/i.test(headers["content-transfer-encoding"] ?? "") ? Buffer.from(bodyRaw.replace(/\s+/g, ""), "base64").toString("utf8") : bodyRaw;
  return { headers, text: text.replace(/\r\n/g, "\n") };
}

/** Reply text without quoted history ("> ..." lines and everything from "On ... wrote:"). */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const l of lines) {
    if (/^On .{5,200} wrote:\s*$/.test(l.trim()) || /^-{2,}\s*Original Message\s*-{2,}/i.test(l.trim()) || /^From: .+/.test(l.trim())) break;
    if (l.trimStart().startsWith(">")) continue;
    out.push(l);
  }
  return out.join("\n").trim();
}

/** Lower-cased address from a From/To header value. */
export function addressOf(header: string): string {
  const m = header.match(/<([^>]+)>/);
  return (m ? m[1] : header).trim().toLowerCase();
}

// ───────────── Live client ─────────────
type Part = { mimeType?: string; body?: { data?: string }; parts?: Part[]; headers?: { name: string; value: string }[] };
type ApiMessage = { id: string; threadId: string; labelIds?: string[]; historyId?: string; internalDate?: string; payload?: Part };

const decode = (d: string) => Buffer.from(d.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");

function textOf(p: Part | undefined): string {
  if (!p) return "";
  if (p.mimeType === "text/plain" && p.body?.data) return decode(p.body.data);
  for (const c of p.parts ?? []) {
    const t = textOf(c);
    if (t) return t;
  }
  if (p.mimeType === "text/html" && p.body?.data) return decode(p.body.data).replace(/<[^>]+>/g, " ");
  return "";
}

export function toGmailMessage(m: ApiMessage): GmailMessage {
  const h = (name: string) => m.payload?.headers?.find((x) => x.name.toLowerCase() === name)?.value ?? "";
  return {
    id: m.id,
    threadId: m.threadId,
    labelIds: m.labelIds ?? [],
    historyId: m.historyId,
    internalDate: Number(m.internalDate ?? 0),
    from: h("from"),
    to: h("to"),
    subject: h("subject"),
    messageIdHeader: h("message-id") || null,
    text: textOf(m.payload),
  };
}

const API = "https://gmail.googleapis.com/gmail/v1/users/me";

export class GmailAuthError extends Error {}

/** Exchange the stored refresh token for an access token (cached until shortly before expiry). */
export async function accessToken(refreshToken: string, signal?: AbortSignal): Promise<{ token: string; expiresAt: number }> {
  const { GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: secret } = env();
  if (!id || !secret) throw new GmailAuthError("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not set");
  const res = await fetchWithRetry("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: id, client_secret: secret, refresh_token: refreshToken, grant_type: "refresh_token" }),
    passStatuses: [400, 401],
    retries: 2,
    signal,
  });
  const json = (await res.json()) as { access_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !json.access_token) throw new GmailAuthError(`token refresh failed: ${json.error ?? res.status}`);
  return { token: json.access_token, expiresAt: Date.now() + ((json.expires_in ?? 3600) - 120) * 1000 };
}

export function liveGmail(refreshToken: string, signal?: AbortSignal): GmailClient {
  let cached: { token: string; expiresAt: number } | null = null;
  const token = async () => (cached && cached.expiresAt > Date.now() ? cached : (cached = await accessToken(refreshToken, signal))).token;
  const call = async (path: string, init: { method?: string; body?: unknown; pass?: number[]; retries?: number } = {}) =>
    fetchWithRetry(`${API}${path}`, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${await token()}`, ...(init.body ? { "content-type": "application/json" } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
      passStatuses: init.pass ?? [],
      retries: init.retries ?? 3,
      signal,
    });

  return {
    async profile() {
      return (await (await call("/profile")).json()) as { emailAddress: string; historyId: string };
    },
    async createDraft(raw, threadId) {
      // No retries: a create that timed out may still have succeeded, and a second one would duplicate the draft.
      const res = await call("/drafts", { method: "POST", body: { message: { raw, ...(threadId ? { threadId } : {}) } }, retries: 0 });
      const d = (await res.json()) as { id: string; message: { id: string; threadId: string } };
      return { draftId: d.id, messageId: d.message.id, threadId: d.message.threadId };
    },
    async getDraft(draftId) {
      const res = await call(`/drafts/${encodeURIComponent(draftId)}?format=minimal`, { pass: [404] });
      if (res.status === 404) return null;
      const d = (await res.json()) as { message: { id: string } };
      return { messageId: d.message.id };
    },
    async deleteDraft(draftId) {
      await call(`/drafts/${encodeURIComponent(draftId)}`, { method: "DELETE", pass: [404] });
    },
    async getThread(threadId) {
      const res = await call(`/threads/${encodeURIComponent(threadId)}?format=full`, { pass: [404] });
      if (res.status === 404) return [];
      const t = (await res.json()) as { messages?: ApiMessage[] };
      return (t.messages ?? []).map(toGmailMessage);
    },
    async getMessage(id) {
      const res = await call(`/messages/${encodeURIComponent(id)}?format=full`, { pass: [404] });
      return res.status === 404 ? null : toGmailMessage((await res.json()) as ApiMessage);
    },
    async history(startHistoryId) {
      const messages: { id: string; threadId: string }[] = [];
      let pageToken: string | undefined;
      let historyId = startHistoryId;
      do {
        const q = new URLSearchParams({ startHistoryId, historyTypes: "messageAdded", maxResults: "500", ...(pageToken ? { pageToken } : {}) });
        const res = await call(`/history?${q}`, { pass: [404] });
        if (res.status === 404) return { expired: true };
        const page = (await res.json()) as { history?: { messagesAdded?: { message: { id: string; threadId: string } }[] }[]; historyId: string; nextPageToken?: string };
        for (const h of page.history ?? []) for (const a of h.messagesAdded ?? []) messages.push({ id: a.message.id, threadId: a.message.threadId });
        historyId = page.historyId;
        pageToken = page.nextPageToken;
      } while (pageToken);
      return { messages, historyId };
    },
  };
}

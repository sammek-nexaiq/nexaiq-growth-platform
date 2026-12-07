import "server-only";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { env } from "../env";

/**
 * Transactional email via Resend (never cold outreach).
 * CONNECTOR_MODE=fixture writes messages to .outbox/emails.jsonl instead of sending.
 */
export type Email = { to: string; subject: string; text: string; html?: string };

export type SendResult = { ok: true; id: string } | { ok: false; error: string };

export const OUTBOX = join(process.cwd(), ".outbox", "emails.jsonl");

export async function sendEmail(msg: Email): Promise<SendResult> {
  const e = env();
  if (e.CONNECTOR_MODE === "fixture") {
    mkdirSync(join(process.cwd(), ".outbox"), { recursive: true });
    appendFileSync(OUTBOX, JSON.stringify({ at: new Date().toISOString(), ...msg }) + "\n");
    return { ok: true, id: `fixture-${Date.now()}` };
  }
  if (!e.RESEND_API_KEY || !e.RESEND_FROM) return { ok: false, error: "RESEND_API_KEY / RESEND_FROM not set" };

  const ctrl = AbortSignal.timeout(10_000);
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${e.RESEND_API_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({ from: e.RESEND_FROM, to: [msg.to], subject: msg.subject, text: msg.text, html: msg.html }),
        signal: ctrl,
      });
      if (res.ok) return { ok: true, id: ((await res.json()) as { id: string }).id };
      if (res.status < 500 && res.status !== 429) return { ok: false, error: `resend ${res.status}: ${(await res.text()).slice(0, 300)}` };
    } catch (err) {
      if (attempt === 3) return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    await new Promise((r) => setTimeout(r, 300 * 2 ** attempt + Math.random() * 200));
  }
  return { ok: false, error: "resend: retries exhausted" };
}

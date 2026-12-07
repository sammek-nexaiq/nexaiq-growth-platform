import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type postgres from "postgres";
import type { Email, SendResult } from "../connectors/email";

/**
 * Magic-link sign-in and sessions on plain Postgres (auth schema, 0000_auth_shim.sql).
 * Tokens and session ids are random 32-byte values; only their SHA-256 is stored.
 * No framework code here: cookies are handled in app/.
 */
export const TOKEN_TTL_MIN = 15;
export const SESSION_TTL_DAYS = 30;
export const THROTTLE_SECONDS = 60;

export const hash = (v: string) => createHash("sha256").update(v).digest("hex");
const token = () => randomBytes(32).toString("base64url");

export type SessionUser = { id: string; email: string };

export type LoginRequestOutcome = "sent" | "unknown_email" | "throttled" | "send_failed";

/**
 * Create a single-use token for an existing user and email the link.
 * Callers show the same message for every outcome so the form can't probe accounts.
 */
export async function requestLogin(
  db: postgres.Sql,
  email: string,
  appUrl: string,
  send: (m: Email) => Promise<SendResult>,
): Promise<LoginRequestOutcome> {
  const addr = email.trim().toLowerCase();
  const [user] = await db<{ id: string }[]>`select id from auth.users where email = ${addr}`;
  if (!user) return "unknown_email";

  const [recent] = await db`
    select 1 from auth.login_tokens
    where user_id = ${user.id} and created_at > now() - (${THROTTLE_SECONDS} * interval '1 second')`;
  if (recent) return "throttled";

  const t = token();
  await db`
    insert into auth.login_tokens (token_hash, user_id, expires_at)
    values (${hash(t)}, ${user.id}, now() + (${TOKEN_TTL_MIN} * interval '1 minute'))`;

  const link = `${appUrl.replace(/\/$/, "")}/auth/confirm?token=${t}`;
  const res = await send({
    to: addr,
    subject: "Your NexaIQ Growth sign-in link",
    text: `Sign in to NexaIQ Growth:\n\n${link}\n\nThe link works once and expires in ${TOKEN_TTL_MIN} minutes. If you did not ask for it, ignore this email.`,
    html: `<p>Sign in to NexaIQ Growth:</p><p><a href="${link}">Sign in</a></p><p>The link works once and expires in ${TOKEN_TTL_MIN} minutes. If you did not ask for it, ignore this email.</p>`,
  });
  return res.ok ? "sent" : "send_failed";
}

/** Consume a token atomically and open a session. Returns the raw session id, or null. */
export async function consumeLoginToken(db: postgres.Sql, rawToken: string): Promise<{ sessionId: string; userId: string } | null> {
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(rawToken)) return null;
  return (await db.begin(async (tx) => {
    const [row] = await tx<{ user_id: string }[]>`
      update auth.login_tokens set used_at = now()
      where token_hash = ${hash(rawToken)} and used_at is null and expires_at > now()
      returning user_id`;
    if (!row) return null;
    const sessionId = token();
    await tx`
      insert into auth.sessions (id_hash, user_id, expires_at)
      values (${hash(sessionId)}, ${row.user_id}, now() + (${SESSION_TTL_DAYS} * interval '1 day'))`;
    await tx`update auth.users set last_sign_in_at = now() where id = ${row.user_id}`;
    return { sessionId, userId: row.user_id };
  })) as { sessionId: string; userId: string } | null;
}

export async function getSessionUser(db: postgres.Sql, sessionId: string | undefined): Promise<SessionUser | null> {
  if (!sessionId) return null;
  const [u] = await db<SessionUser[]>`
    update auth.sessions s set last_seen_at = now()
    from auth.users u
    where s.id_hash = ${hash(sessionId)} and s.expires_at > now() and u.id = s.user_id
    returning u.id, u.email`;
  return u ?? null;
}

export async function revokeSession(db: postgres.Sql, sessionId: string | undefined): Promise<void> {
  if (sessionId) await db`delete from auth.sessions where id_hash = ${hash(sessionId)}`;
}

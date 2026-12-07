import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { consumeLoginToken, getSessionUser, hash, requestLogin, revokeSession } from "@/lib/auth/magic-link";
import type { Email } from "@/lib/connectors/email";

const url = process.env.TEST_DATABASE_URL;
const EMAIL = `ml${Date.now()}@test.local`;

describe.skipIf(!url)("magic link (db)", () => {
  let sql: postgres.Sql;
  const outbox: Email[] = [];
  const send = async (m: Email) => { outbox.push(m); return { ok: true as const, id: "t" }; };
  const tokenFrom = (m: Email) => new URL(m.text.match(/https?:\/\/\S+/)![0]).searchParams.get("token")!;

  beforeAll(async () => {
    sql = postgres(url!, { prepare: false, max: 2, onnotice: () => {} });
    await sql`insert into auth.users (email) values (${EMAIL})`;
  });
  afterAll(async () => {
    await sql`delete from auth.users where email = ${EMAIL}`;
    await sql.end();
  });

  it("unknown email sends nothing", async () => {
    expect(await requestLogin(sql, "nobody@test.local", "https://app.test", send)).toBe("unknown_email");
    expect(outbox).toHaveLength(0);
  });

  it("sends a link from the configured app URL and stores only the hash", async () => {
    expect(await requestLogin(sql, EMAIL.toUpperCase(), "https://app.test/", send)).toBe("sent");
    const t = tokenFrom(outbox[0]);
    expect(outbox[0].text).toContain("https://app.test/auth/confirm?token=");
    const rows = await sql`select token_hash from auth.login_tokens where token_hash = ${hash(t)}`;
    expect(rows).toHaveLength(1);
    const raw = await sql`select 1 from auth.login_tokens where token_hash = ${t}`;
    expect(raw).toHaveLength(0);
  });

  it("throttles repeat requests", async () => {
    expect(await requestLogin(sql, EMAIL, "https://app.test", send)).toBe("throttled");
    expect(outbox).toHaveLength(1);
  });

  it("token works once and opens a session", async () => {
    const t = tokenFrom(outbox[0]);
    const s = await consumeLoginToken(sql, t);
    expect(s).not.toBeNull();
    expect(await consumeLoginToken(sql, t)).toBeNull();
    expect((await getSessionUser(sql, s!.sessionId))?.email).toBe(EMAIL);
    await revokeSession(sql, s!.sessionId);
    expect(await getSessionUser(sql, s!.sessionId)).toBeNull();
  });

  it("expired tokens are rejected", async () => {
    await sql`update auth.login_tokens set created_at = now() - interval '2 minutes'
              where user_id = (select id from auth.users where email = ${EMAIL})`;
    expect(await requestLogin(sql, EMAIL, "https://app.test", send)).toBe("sent");
    const t = tokenFrom(outbox[1]);
    await sql`update auth.login_tokens set expires_at = now() - interval '1 second' where token_hash = ${hash(t)}`;
    expect(await consumeLoginToken(sql, t)).toBeNull();
    expect(await consumeLoginToken(sql, "garbage")).toBeNull();
  });
});

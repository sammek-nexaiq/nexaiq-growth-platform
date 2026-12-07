/**
 * Row-level security on plain Postgres: reads through withUser() run as app_user
 * and see only the user's tenants. Needs a migrated TEST_DATABASE_URL.
 */
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withUser } from "@/lib/db";

const url = process.env.TEST_DATABASE_URL;
const T = `rls${Date.now()}`;

describe.skipIf(!url)("RLS isolation (db)", () => {
  let sql: postgres.Sql;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    sql = postgres(url!, { prepare: false, max: 2, onnotice: () => {} });
    const [a] = await sql<{ id: string }[]>`insert into tenants (slug, name) values (${T + "-a"}, 'A') returning id`;
    const [b] = await sql<{ id: string }[]>`insert into tenants (slug, name) values (${T + "-b"}, 'B') returning id`;
    const [ua] = await sql<{ id: string }[]>`insert into auth.users (email) values (${T + "-a@test.local"}) returning id`;
    const [op] = await sql<{ id: string }[]>`insert into auth.users (email) values (${T + "-op@test.local"}) returning id`;
    Object.assign(ids, { a: a.id, b: b.id, ua: ua.id, op: op.id });
    await sql`insert into memberships (user_id, tenant_id, role) values (${ua.id}, ${a.id}, 'client_viewer'), (${op.id}, null, 'operator')`;
    await sql`insert into jobs (tenant_id, type, idempotency_key) values (${a.id}, ${T}, 'a'), (${b.id}, ${T}, 'b')`;
    await sql`insert into mailboxes (tenant_id, address, oauth_token_enc) values (${a.id}, 'x@a.test', '\\x01'::bytea)`;
  });

  afterAll(async () => {
    await sql`delete from tenants where slug like ${T + "%"}`;
    await sql`delete from auth.users where email like ${T + "%"}`;
    await sql.end();
  });

  const slugs = (rows: { slug: string }[]) => rows.map((r) => r.slug).filter((s) => s.startsWith(T)).sort();

  it("a client user sees only their tenant", async () => {
    const rows = await withUser(sql, ids.ua, (tx) => tx<{ slug: string }[]>`select slug from tenants`);
    expect(slugs(rows)).toEqual([`${T}-a`]);
    const jobs = await withUser(sql, ids.ua, (tx) => tx<{ tenant_id: string }[]>`select tenant_id from jobs where type = ${T}`);
    expect(jobs.map((j) => j.tenant_id)).toEqual([ids.a]);
  });

  it("no user sees nothing", async () => {
    const rows = await withUser(sql, null, (tx) => tx<{ slug: string }[]>`select slug from tenants`);
    expect(slugs(rows)).toEqual([]);
    const ms = await withUser(sql, null, (tx) => tx`select 1 from memberships`);
    expect(ms.length).toBe(0);
  });

  it("the operator sees every tenant", async () => {
    const rows = await withUser(sql, ids.op, (tx) => tx<{ slug: string }[]>`select slug from tenants`);
    expect(slugs(rows)).toEqual([`${T}-a`, `${T}-b`]);
  });

  it("memberships show only the user's own rows", async () => {
    const ms = await withUser(sql, ids.ua, (tx) => tx<{ user_id: string }[]>`select user_id from memberships`);
    expect(new Set(ms.map((m) => m.user_id))).toEqual(new Set([ids.ua]));
  });

  it("app_user cannot write, read views, read token columns or the auth tables", async () => {
    await expect(withUser(sql, ids.op, (tx) => tx`insert into tenants (slug, name) values (${T + "-x"}, 'X')`)).rejects.toThrow(/permission denied/);
    await expect(withUser(sql, ids.op, (tx) => tx`select * from v_firm_signals`)).rejects.toThrow(/permission denied/);
    await expect(withUser(sql, ids.op, (tx) => tx`select oauth_token_enc from mailboxes`)).rejects.toThrow(/permission denied/);
    await expect(withUser(sql, ids.op, (tx) => tx`select * from auth.sessions`)).rejects.toThrow(/permission denied/);
    const ok = await withUser(sql, ids.ua, (tx) => tx`select address from mailboxes where tenant_id = ${ids.a}`);
    expect(ok.length).toBe(1);
  });

  it("identity does not leak to the next query on the same pool", async () => {
    await withUser(sql, ids.op, (tx) => tx`select 1`);
    const [r] = await sql<{ uid: string | null; role: string }[]>`select auth.uid() as uid, current_user as role`;
    expect(r.uid).toBeNull();
    expect(r.role).not.toBe("app_user");
  });
});

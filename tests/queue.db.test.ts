/**
 * Job queue against a real Postgres (local Supabase). Skipped when
 * TEST_DATABASE_URL is not set, e.g. in CI without a database.
 */
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { claim, complete, enqueue, fail, recoverStuck, requeue } from "@/lib/jobs/queue";
import { handlers } from "@/lib/jobs/handlers";
import { runJob } from "@/lib/jobs/runner";

const url = process.env.TEST_DATABASE_URL;
const T = `test-${Date.now()}`;

describe.skipIf(!url)("job queue (db)", () => {
  let sql: postgres.Sql;
  beforeAll(() => { sql = postgres(url!, { prepare: false, onnotice: () => {} }); });
  afterAll(async () => {
    await sql`delete from jobs where type like ${T + "%"}`;
    await sql.end();
  });

  it("enqueue is idempotent per key", async () => {
    const a = await enqueue(sql, { type: `${T}-a`, idempotencyKey: "k1" });
    const b = await enqueue(sql, { type: `${T}-a`, idempotencyKey: "k1" });
    expect(a).not.toBeNull();
    expect(b).toBeNull();
  });

  it("claims each job once across concurrent claimers", async () => {
    const type = `${T}-c`;
    for (let i = 0; i < 6; i++) await enqueue(sql, { type, idempotencyKey: `c${i}` });
    const [x, y] = await Promise.all([claim(sql, 5), claim(sql, 5)]);
    const mine = [...x, ...y].filter((j) => j.type === type).map((j) => j.id);
    expect(new Set(mine).size).toBe(mine.length);
    for (const id of mine) await complete(sql, id);
  });

  it("backs off, then fails after max_attempts", async () => {
    const id = (await enqueue(sql, { type: `${T}-f`, idempotencyKey: "f", maxAttempts: 2 }))!;
    expect(await fail(sql, id, "boom")).toBe("queued");
    const [j] = await sql`select attempts, run_after > now() + interval '90 seconds' as later from jobs where id = ${id}`;
    expect(j).toMatchObject({ attempts: 1, later: true });
    expect(await fail(sql, id, "boom")).toBe("failed");
  });

  it("recovers stuck jobs and requeues on shutdown", async () => {
    const id = (await enqueue(sql, { type: `${T}-s`, idempotencyKey: "s" }))!;
    await sql`update jobs set status = 'running', updated_at = now() - interval '31 minutes' where id = ${id}`;
    expect(await recoverStuck(sql, 30)).toBeGreaterThanOrEqual(1);
    await sql`update jobs set status = 'running' where id = ${id}`;
    await requeue(sql, [id]);
    const [j] = await sql`select status, attempts from jobs where id = ${id}`;
    expect(j).toMatchObject({ status: "queued", attempts: 0 });
  });

  it("kill switch cancels outreach jobs", async () => {
    const [t] = await sql<{ id: string }[]>`insert into tenants (slug, name, outreach_paused) values (${T}, 'Test', true) returning id`;
    try {
      const id = (await enqueue(sql, { type: `${T}-o`, tenantId: t.id, idempotencyKey: "o" }))!;
      await sql`update jobs set status = 'running' where id = ${id}`;
      const [job] = await sql`select * from jobs where id = ${id}`;
      const ran: string[] = [];
      const outcome = await runJob(sql, job as never, { ...handlers, [`${T}-o`]: { outreach: true, run: async () => { ran.push("x"); } } }, new AbortController().signal);
      expect(outcome).toBe("cancelled");
      expect(ran).toEqual([]);
    } finally {
      await sql`delete from tenants where id = ${t.id}`;
    }
  });
});

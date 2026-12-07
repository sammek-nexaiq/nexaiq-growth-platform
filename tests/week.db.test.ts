/**
 * Phase 7 "done when" (BUILD_PACK §9): a synthetic week renders the right
 * numbers, stage moves need a lost reason, the Sheet mirror writes both tabs
 * (fixture file), and the digest goes out once with only numbers from code.
 * Needs a migrated TEST_DATABASE_URL.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const T = `wk${Date.now()}`;
const OUTBOX = join(process.cwd(), ".outbox", "emails.jsonl");
const outbox = () => (existsSync(OUTBOX) ? readFileSync(OUTBOX, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { to: string; subject: string; text: string }) : []);

// Monday 7 Dec 2026, 10:00 IST: the last full week is Mon 30 Nov 00:00 IST to Mon 7 Dec.
const NOW = new Date("2026-12-07T04:30:00Z");
const IN_WEEK = new Date("2026-12-02T06:00:00Z"); // Wed, inside the week before NOW
const PREV_WEEK = new Date("2026-11-25T06:00:00Z");

describe.skipIf(!url)("pipeline, metrics, mirror, digest (db, fixtures)", () => {
  let sql: postgres.Sql;
  let tenantId = "";
  const firm: Record<string, string> = {};
  let L: {
    week: typeof import("@/lib/metrics/week");
    digest: typeof import("@/lib/metrics/digest");
    stage: typeof import("@/lib/pipeline/set-stage");
    jobs: typeof import("@/lib/metrics/jobs");
    call: typeof import("@/lib/ai/call");
    fixture: typeof import("@/lib/ai/fixture-client");
    ai: typeof import("@/lib/ai");
    dw: typeof import("@/lib/ai/prompts/digest-writer");
  };
  const writer = (i: import("@/lib/ai/call").CallInput) =>
    L.call.callAgent(L.dw.digestWriter, i, {
      client: L.fixture.fixtureClient("digest-writer"),
      models: { fast: "claude-haiku-5-5", smart: "claude-sonnet-5-5" },
      log: (row) => L.ai.logAiCall(sql, row),
      withinBudget: async () => true,
    });
  const job = (type: string) => ({ id: "0", type, tenant_id: tenantId, payload: {} }) as unknown as import("@/lib/jobs/queue").Job;

  beforeAll(async () => {
    vi.stubEnv("CONNECTOR_MODE", "fixture");
    vi.stubEnv("DATABASE_URL", url!);
    vi.stubEnv("OPERATOR_EMAIL", "ops@nexa.test");
    sql = postgres(url!, { prepare: false, max: 2, onnotice: () => {} });
    L = {
      week: await import("@/lib/metrics/week"),
      digest: await import("@/lib/metrics/digest"),
      stage: await import("@/lib/pipeline/set-stage"),
      jobs: await import("@/lib/metrics/jobs"),
      call: await import("@/lib/ai/call"),
      fixture: await import("@/lib/ai/fixture-client"),
      ai: await import("@/lib/ai"),
      dw: await import("@/lib/ai/prompts/digest-writer"),
    };
    const [t] = await sql<{ id: string }[]>`insert into tenants (slug, name, config) values (${T}, 'Week Maker', ${sql.json({ name: "Week Maker", sheet: { spreadsheet_id: "TO_CONFIRM" } })}) returning id`;
    tenantId = t.id;
    for (const k of ["alpha", "beta", "gamma"]) {
      const [f] = await sql<{ id: string }[]>`insert into firms (tenant_id, name, name_norm, country) values (${tenantId}, ${`${k} Medical`}, ${k}, 'US') returning id`;
      firm[k] = f.id;
      await sql`insert into pipeline_events (tenant_id, firm_id, stage, occurred_at) values (${tenantId}, ${f.id}, 'contacted', ${PREV_WEEK})`;
    }
    const contacts = await sql<{ id: string }[]>`
      insert into contacts (tenant_id, firm_id, email, email_status, source, created_at) values
        (${tenantId}, ${firm.alpha}, ${`a@${T}.test`}, 'verified', 'manual', ${IN_WEEK}),
        (${tenantId}, ${firm.beta}, ${`b@${T}.test`}, 'verified', 'manual', ${IN_WEEK}),
        (${tenantId}, ${firm.gamma}, ${`c@${T}.test`}, 'verified', 'manual', ${PREV_WEEK})
      returning id`;
    const [q] = await sql<{ id: string }[]>`insert into outreach_sequences (tenant_id, firm_id, contact_id) values (${tenantId}, ${firm.alpha}, ${contacts[0].id}) returning id`;
    const [q2] = await sql<{ id: string }[]>`insert into outreach_sequences (tenant_id, firm_id, contact_id) values (${tenantId}, ${firm.beta}, ${contacts[1].id}) returning id`;
    for (const [seq, step] of [[q.id, 1], [q.id, 2], [q2.id, 1], [q2.id, 2]] as const)
      await sql`insert into outreach_messages (tenant_id, sequence_id, step, due_at, status, sent_at) values (${tenantId}, ${seq}, ${step}, ${IN_WEEK}, 'sent', ${IN_WEEK})`;
    await sql`insert into outreach_messages (tenant_id, sequence_id, step, due_at, status) values (${tenantId}, ${q2.id}, 3, ${IN_WEEK}, 'in_gmail')`;
    await sql`insert into replies (tenant_id, sequence_id, gmail_message_id, received_at, label) values
      (${tenantId}, ${q.id}, ${`${T}-r1`}, ${IN_WEEK}, 'interested'),
      (${tenantId}, ${q2.id}, ${`${T}-r2`}, ${IN_WEEK}, 'bounce')`;
    await sql`insert into intakes (tenant_id, door, contact_name, company, email, form, status, submitted_at) values
      (${tenantId}, 'range', 'Ann', 'Alpha Medical', ${`a@${T}.test`}, '{}', 'received', ${IN_WEEK}),
      (${tenantId}, 'design', 'Bob', 'Beta Medical', ${`b@${T}.test`}, '{}', 'received', ${IN_WEEK})`;
    await sql`insert into ai_calls (tenant_id, agent, model, prompt_version, input_hash, cost_usd, status, created_at) values (${tenantId}, 'x', 'm', 'x@1', 'h', 0.42, 'ok', ${IN_WEEK})`;
    await sql`insert into baselines (tenant_id, metric, value) values (${tenantId}, 'intakes', 1), (${tenantId}, 'reply_rate', 5)`;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql`delete from tenants where slug = ${T}`;
    await sql.end();
  });

  it("weeks start Monday 00:00 India time", () => {
    expect(L.week.weekStart(new Date("2026-12-07T04:30:00Z")).toISOString()).toBe("2026-12-06T18:30:00.000Z");
    expect(L.week.weekStart(new Date("2026-12-06T18:29:00Z")).toISOString()).toBe("2026-11-29T18:30:00.000Z");
  });

  it("stage moves: manual stages only, lost needs a reason", async () => {
    expect(L.stage.setStageInput.safeParse({ firm_id: firm.gamma, stage: "lost" }).success).toBe(false);
    expect(L.stage.setStageInput.safeParse({ firm_id: firm.gamma, stage: "contacted" }).success).toBe(false);
    const move = async (k: string, input: Record<string, unknown>) => {
      await L.stage.setStage(sql, tenantId, null as unknown as string, L.stage.setStageInput.parse({ firm_id: firm[k], ...input }));
      await sql`update pipeline_events set occurred_at = ${IN_WEEK} where firm_id = ${firm[k]} and occurred_at > ${IN_WEEK}`;
    };
    await move("alpha", { stage: "quoted", value_usd: "12000" });
    await move("beta", { stage: "sample_requested" });
    await move("gamma", { stage: "lost", lost_reason: "price", note: "Too expensive" });
    await expect(L.stage.setStage(sql, tenantId, null as unknown as string, L.stage.setStageInput.parse({ firm_id: "00000000-0000-4000-8000-000000000000", stage: "quoted" }))).rejects.toThrow("unknown firm");
  });

  it("synthetic week: the numbers", async () => {
    const from = L.week.addDays(L.week.weekStart(NOW), -7);
    const w = await L.week.weekMetrics(sql, tenantId, from);
    expect(w).toMatchObject({ verified_contacts: 2, emails_sent: 4, replies: 1, reply_rate: 25, intakes: 2, quotes: 1, sample_requests: 1, ai_spend_usd: 0.42 });
    const prev = await L.week.weekMetrics(sql, tenantId, L.week.addDays(from, -7));
    expect(prev).toMatchObject({ verified_contacts: 1, emails_sent: 0, reply_rate: null, intakes: 0 });
    expect(await L.week.baselines(sql, tenantId)).toEqual({ intakes: 1, reply_rate: 5 });
    expect(await L.week.needsYou(sql, tenantId)).toEqual([{ label: "Drafts waiting in Gmail", count: 1, href: "/app/outreach" }]);
  });

  it("sheet mirror: skipped without a sheet id, then writes Pipeline and Intakes tabs", async () => {
    await expect(L.jobs.metricsHandlers["sheet-mirror"].run({ sql, job: job("sheet-mirror"), signal: new AbortController().signal })).rejects.toThrow("spreadsheet_id is not set");
    await sql`update tenants set config = jsonb_set(config, '{sheet}', ${sql.json({ spreadsheet_id: `sheet-${T}` })}) where id = ${tenantId}`;
    await L.jobs.metricsHandlers["sheet-mirror"].run({ sql, job: job("sheet-mirror"), signal: new AbortController().signal });
    const tabs = JSON.parse(readFileSync(join(process.cwd(), ".outbox", "sheets", `sheet-${T}.json`), "utf8")) as Record<string, unknown[][]>;
    expect(Object.keys(tabs)).toEqual(["Pipeline", "Intakes"]);
    expect(tabs.Pipeline).toHaveLength(4); // header + 3 firms
    const lost = tabs.Pipeline.find((r) => r[0] === "gamma Medical")!;
    expect(lost[4]).toBe("lost");
    expect(lost[7]).toBe("price");
    expect(tabs.Pipeline.find((r) => r[0] === "alpha Medical")![6]).toBe(12000);
    expect(tabs.Intakes.slice(1).map((r) => r[1]).sort()).toEqual(["Alpha Medical", "Beta Medical"]);
  });

  it("digest: model words only the given numbers; sent once to admins and operator", async () => {
    expect(L.digest.unsupportedNumbers("Up 40% to 3 intakes", "intakes: 3, baseline 1")).toEqual(["40"]);
    const [u] = await sql<{ id: string }[]>`insert into auth.users (email) values (${`admin@${T}.test`}) returning id`;
    await sql`insert into memberships (user_id, tenant_id, role) values (${u.id}, ${tenantId}, 'client_admin')`;

    // A model that invents a number is not used; code writes the text.
    const liar = async () => ({ ok: true as const, aiCallId: "0", data: { headline: "Intakes up 300%", body: "Great week.", needs_you: [] } });
    const before = outbox().length;
    const r1 = await L.digest.writeDigest(sql, tenantId, NOW, { runWriter: liar });
    expect(r1).toMatchObject({ status: "sent", recipients: 2, source: "code" });
    expect(r1.digest!.headline).toBe("2 intakes, 4 emails sent, 1 quote last week");
    const mails = outbox().slice(before).filter((m) => m.subject.startsWith("Week Maker weekly:")); // other test files share the outbox
    expect(mails.map((m) => m.to).sort()).toEqual([`admin@${T}.test`, "ops@nexa.test"]);
    expect(mails[0].text).toContain("Reply rate: 25% (last week n/a, baseline 5%)");

    // Same week again: nothing sent.
    expect((await L.digest.writeDigest(sql, tenantId, NOW, { runWriter: writer })).status).toBe("already_sent");
    expect(outbox().slice(before).filter((m) => m.subject.startsWith("Week Maker weekly:"))).toHaveLength(2);

    // A retry after a crash between sends (week marker missing) skips recipients who already have it.
    await sql`delete from audit_log where tenant_id = ${tenantId} and action = 'digest.sent'`;
    await L.digest.writeDigest(sql, tenantId, NOW, { runWriter: liar });
    expect(outbox().slice(before).filter((m) => m.subject.startsWith("Week Maker weekly:"))).toHaveLength(2);

    // Next week, with the fixture model: its numbers all come from the input.
    await sql`delete from audit_log where tenant_id = ${tenantId} and action in ('digest.sent', 'digest.mail')`;
    const r2 = await L.digest.writeDigest(sql, tenantId, NOW, { runWriter: writer });
    expect(r2.source).toBe("ai");
    expect(r2.digest!.headline).toMatch(/2 intakes/);
    const [c] = await sql<{ prompt_version: string; status: string }[]>`select prompt_version, status from ai_calls where tenant_id = ${tenantId} and agent = 'digest-writer'`;
    expect(c).toEqual({ prompt_version: "digest-writer@1", status: "ok" });
  });
});

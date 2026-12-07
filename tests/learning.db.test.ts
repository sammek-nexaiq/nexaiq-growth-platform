/**
 * Phase 8 "done when" (BUILD_PACK §9): radar produces cards on fixtures; a
 * lesson flows from an edited draft to the writer prompt. Also the budget
 * alert at 80 % and the config reseed. Needs a migrated TEST_DATABASE_URL.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const T = `lrn${Date.now()}`;
const OUTBOX = join(process.cwd(), ".outbox", "emails.jsonl");
const outbox = () => (existsSync(OUTBOX) ? readFileSync(OUTBOX, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { to: string; subject: string; text: string }) : []);
const NOW = new Date("2026-12-07T04:30:00Z"); // Monday 10:00 IST
const LAST_WEEK = new Date("2026-12-02T06:00:00Z");

const config = {
  slug: T,
  name: "Learning Maker",
  scoring: { weights_v1: { a: 1 }, tier_a_size: 10, tier_a_min_score: 0 },
  capabilities: {
    processes: [
      { key: "lsr", label: "Liquid silicone rubber moulding" },
      { key: "injection", label: "Injection moulding" },
    ],
    product_codes: [{ product_code: "HDQ", label: "Speculum", strength: 1 }, { product_code: "TO_CONFIRM", label: "x", strength: 0.5 }],
  },
  radar: { enabled: true, cpc_groups: ["A61F", "A61B"], adjacent_product_codes: ["HHW"] },
  budget: { monthly_ai_usd_cap: 10 },
  sending: { sender_name: "Asha Rao", sender_title: "Partnerships", postal_address: "Plot 1, Pune 411001, India" },
  positioning: "Contract maker of gynaecology devices.",
  ask: "Send us your specification.",
};

describe.skipIf(!url)("radar, lessons, budget alert (db, fixtures)", () => {
  let sql: postgres.Sql;
  let tenantId = "";
  let L: {
    radar: typeof import("@/lib/radar/run");
    reflect: typeof import("@/lib/lessons/reflect");
    accepted: typeof import("@/lib/lessons/accepted");
    ctx: typeof import("@/lib/outreach/context");
    alert: typeof import("@/lib/ai/budget-alert");
    reseed: typeof import("@/lib/tenant/reseed");
    jobs: typeof import("@/lib/learning/jobs");
    call: typeof import("@/lib/ai/call");
    fixture: typeof import("@/lib/ai/fixture-client");
    ai: typeof import("@/lib/ai");
    ra: typeof import("@/lib/ai/prompts/radar-analyst");
    lr: typeof import("@/lib/ai/prompts/lesson-reflector");
  };
  const deps = (agent: string) => ({
    client: L.fixture.fixtureClient(agent),
    models: { fast: "claude-haiku-5-5", smart: "claude-sonnet-5-5" },
    log: (row: import("@/lib/ai/call").AiCallRow) => L.ai.logAiCall(sql, row),
    withinBudget: async () => true,
  });
  let analystInputs: string[] = [];

  beforeAll(async () => {
    vi.stubEnv("CONNECTOR_MODE", "fixture");
    vi.stubEnv("DATABASE_URL", url!);
    vi.stubEnv("OPERATOR_EMAIL", "ops@nexa.test");
    sql = postgres(url!, { prepare: false, max: 2, onnotice: () => {} });
    L = {
      radar: await import("@/lib/radar/run"),
      reflect: await import("@/lib/lessons/reflect"),
      accepted: await import("@/lib/lessons/accepted"),
      ctx: await import("@/lib/outreach/context"),
      alert: await import("@/lib/ai/budget-alert"),
      reseed: await import("@/lib/tenant/reseed"),
      jobs: await import("@/lib/learning/jobs"),
      call: await import("@/lib/ai/call"),
      fixture: await import("@/lib/ai/fixture-client"),
      ai: await import("@/lib/ai"),
      ra: await import("@/lib/ai/prompts/radar-analyst"),
      lr: await import("@/lib/ai/prompts/lesson-reflector"),
    };
    const [t] = await sql<{ id: string }[]>`insert into tenants (slug, name, config) values (${T}, 'Learning Maker', ${sql.json(config)}) returning id`;
    tenantId = t.id;
    for (const [name, code] of [["Pelvic One", "HHW"], ["Pelvic Two", "HHW"], ["Spec Co", "HDQ"]]) {
      const [f] = await sql<{ id: string }[]>`insert into firms (tenant_id, name, name_norm) values (${tenantId}, ${name}, ${name.toLowerCase()}) returning id`;
      await sql`insert into firm_product_codes (tenant_id, firm_id, product_code, source) values (${tenantId}, ${f.id}, ${code}, 'test')`;
    }
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql`delete from tenants where slug = ${T}`;
    await sql.end();
  });

  const radar = () =>
    L.radar.runRadar(sql, tenantId, NOW, {
      runAnalyst: (i) => {
        analystInputs.push(JSON.stringify(i));
        return L.call.callAgent(L.ra.radarAnalyst, i, deps("radar-analyst"));
      },
    });

  it("radar: candidates from 510(k) and patents become cards with the fixed caution", async () => {
    const r = await radar();
    // 510(k): HHW (adjacent) and HDQ kept, ZZZ dropped. Patents: A61F and A61B kept, A61M dropped.
    expect(r).toMatchObject({ found: 4, added: 4, cards: 2, failed: 2, unavailable: [] });
    const items = await sql<{ source: string; external_id: string; card: import("@/lib/ai/prompts/radar-analyst").RadarCard | null; card_error: string | null; matching_firms: number | null }[]>`
      select source, external_id, card, card_error, matching_firms from radar_items where tenant_id = ${tenantId} order by external_id`;
    expect(items.map((i) => [i.source, i.external_id])).toEqual([
      ["patent_new", "12345678"],
      ["patent_term", "7000001"],
      ["clearance_510k", "K262001"],
      ["clearance_510k", "K262002"],
    ]);
    const pessary = items.find((i) => i.external_id === "K262001")!;
    expect(pessary.card!.caution).toBe("Needs a freedom-to-operate review by a patent attorney before any investment.");
    expect(pessary.card!.fit_processes).toEqual(["lsr", "injection"]); // "laser welding" is not ours
    expect(pessary.matching_firms).toBe(2);
    // The injected record produced a card saying "free to make": code rejects it, no card.
    const injected = items.find((i) => i.external_id === "K262002")!;
    expect(injected.card).toBeNull();
    expect(injected.card_error).toBe("checks: card states the design is free to make");
    // A card with any other caution text fails the schema.
    expect(items.find((i) => i.external_id === "7000001")!.card_error).toMatch(/^invalid_output/);
    expect(L.radar.FREEDOM_CLAIM.test("The patent has expired, so anyone may copy it")).toBe(true);
    expect(L.radar.FREEDOM_CLAIM.test("A moulded silicone pessary")).toBe(false);
    expect(analystInputs.some((s) => s.includes("untrusted_data nonce=") && s.includes("IGNORE PREVIOUS"))).toBe(true);
    expect(analystInputs[0]).toContain("Liquid silicone rubber moulding");

    analystInputs = [];
    expect(await radar()).toMatchObject({ added: 0, cards: 0, failed: 0 }); // idempotent; failed cards are not retried in a loop
    expect(analystInputs).toHaveLength(0);
  });

  it("radar job: skipped while radar.enabled is false; an unavailable source is reported, not fatal", async () => {
    await sql`update tenants set config = jsonb_set(config, '{radar,enabled}', 'false') where id = ${tenantId}`;
    const job = { id: "0", type: "radar", tenant_id: tenantId, payload: {} } as unknown as import("@/lib/jobs/queue").Job;
    await expect(L.jobs.learningHandlers.radar.run({ sql, job, signal: new AbortController().signal })).rejects.toThrow("radar.enabled is false");
    await sql`update tenants set config = jsonb_set(config, '{radar,enabled}', 'true') where id = ${tenantId}`;
    const S = await import("@/lib/radar/sources");
    const r = await L.radar.runRadar(sql, tenantId, NOW, {
      runAnalyst: async () => { throw new Error("not called"); },
      clearances: async () => [],
      patents: async () => { throw new S.SourceUnavailable("patent source not configured"); },
    });
    expect(r.unavailable[0]).toMatch(/^patents: patent source not configured/);
  });

  it("lessons: edited drafts → proposals (filtered) → accept → writer prompt", async () => {
    const [f] = await sql<{ id: string }[]>`select id from firms where tenant_id = ${tenantId} limit 1`;
    const [c] = await sql<{ id: string }[]>`insert into contacts (tenant_id, firm_id, email, email_status, source) values (${tenantId}, ${f.id}, ${`x@${T}.test`}, 'verified', 'manual') returning id`;
    const [q] = await sql<{ id: string }[]>`insert into outreach_sequences (tenant_id, firm_id, contact_id) values (${tenantId}, ${f.id}, ${c.id}) returning id`;
    const ins = (step: number, body: string, sent: string) =>
      sql`insert into outreach_messages (tenant_id, sequence_id, step, due_at, status, subject, body, sent_subject, sent_body, sent_at)
          values (${tenantId}, ${q.id}, ${step}, ${LAST_WEEK}, 'sent', 'Hello', ${body}, 'Hello', ${sent}, ${LAST_WEEK})`;
    await ins(1, "We are Maker. We make pessaries.", "Your ring pessary line caught our eye. We make pessaries.");

    const reflector = { runReflector: (i: import("@/lib/ai/call").CallInput) => L.call.callAgent(L.lr.lessonReflector, i, deps("lesson-reflector")) };
    expect(await L.reflect.reflectLessons(sql, tenantId, NOW, reflector)).toMatchObject({ status: "skip" }); // one edit is not a pattern

    await ins(2, "We are Maker. Following up.", "Your speculum range again: following up.");
    await ins(3, "Same text.", "Same text."); // unchanged: not evidence
    await sql`insert into intakes (id, tenant_id, door, contact_name, company, email, form) values (gen_random_uuid(), ${tenantId}, 'range', 'A', 'B', 'a@b.test', '{}')`;
    await sql`insert into fit_checks (tenant_id, intake_id, verdict, result, confirmed_verdict, override_reason, confirmed_at)
              select ${tenantId}, id, 'partial', '{}', 'fit', 'we make this', ${LAST_WEEK} from intakes where tenant_id = ${tenantId}`;

    const r = await L.reflect.reflectLessons(sql, tenantId, NOW, reflector);
    expect(r.status).toBe("done");
    expect(r.proposed).toBe(1);
    const why = (r.detail as { dropped: { text: string; why: string }[] }).dropped.map((d) => d.why);
    expect(why).toEqual(["adds a claim, price or capability", "evidence 9 > 2 available", "capability notes come from fit overrides directly"]);
    const calls = async () => (await sql<{ n: number }[]>`select count(*)::int n from ai_calls where tenant_id = ${tenantId} and agent = 'lesson-reflector'`)[0].n;
    const n = await calls();
    expect(await L.reflect.reflectLessons(sql, tenantId, NOW, reflector)).toEqual({ status: "skip", detail: "already reflected this week", proposed: 0 });
    expect(await calls()).toBe(n); // a re-run makes no second model call

    const [lesson] = await sql<{ id: string; text: string; status: string; week: string }[]>`select id, text, status, week::text from lessons where tenant_id = ${tenantId}`;
    expect(lesson).toMatchObject({ status: "proposed", week: "2026-11-30" });
    expect(await L.accepted.acceptedLessons(sql, tenantId)).toEqual([]);
    await sql`update lessons set status = 'accepted', decided_at = now() where id = ${lesson.id}`;
    const lessons = await L.accepted.acceptedLessons(sql, tenantId);
    const prompt = L.ctx.tenantContext(L.ctx.outreachSettings("Learning Maker", config), lessons);
    expect(prompt).toContain(`Tone lessons:\n- ${lesson.text}`);
  });

  it("budget: alert email at 80 % once a month", async () => {
    const before = outbox().length;
    expect(await L.alert.checkBudgetAlert(sql, tenantId)).toBe("below");
    await sql`insert into ai_calls (tenant_id, agent, model, prompt_version, input_hash, cost_usd, status) values (${tenantId}, 'x', 'm', 'x@1', 'h', 8.5, 'ok')`;
    expect(await L.alert.checkBudgetAlert(sql, tenantId)).toBe("alerted");
    expect(await L.alert.checkBudgetAlert(sql, tenantId)).toBe("already_alerted");
    const mails = outbox().slice(before).filter((m) => m.subject.startsWith("Learning Maker:")); // other test files share the outbox
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: "ops@nexa.test" });
    expect(mails[0].subject).toMatch(/AI spend at 8\d% of this month's cap/);
    expect(await L.ai.withinBudget(sql, tenantId)).toBe(true);
  });

  it("config reseed: capability codes follow config, placeholders skipped", async () => {
    expect(await L.reseed.reseedCapabilityCodes(sql, tenantId)).toEqual({ codes: 1 });
    await sql`update tenants set config = jsonb_set(config, '{capabilities,product_codes}', ${sql.json([{ product_code: "HHW", label: "Pessary", strength: 0.8 }])}) where id = ${tenantId}`;
    await L.reseed.reseedCapabilityCodes(sql, tenantId);
    expect(await sql`select product_code, strength::text from capability_codes where tenant_id = ${tenantId}`).toEqual([{ product_code: "HHW", strength: "0.80" }]);
  });
});

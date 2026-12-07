/**
 * Fit check (BUILD_PACK §4.4 "done when", on fixtures): three test intakes —
 * clear fit, partial with missing material, out-of-scope implant — get the
 * right verdicts; a confirmed verdict becomes a guarded Gmail draft.
 * Needs a migrated TEST_DATABASE_URL.
 */
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const T = `fit${Date.now()}`;

const config = {
  name: "Maker Devices",
  positioning: "Contract maker of gynaecology instruments.",
  ask: "Send us your specification.",
  approved_claims: [],
  never_name: [],
  banned_phrases: [],
  capabilities: {
    processes: [
      { key: "lsr", label: "Liquid silicone rubber moulding" },
      { key: "injection", label: "Injection moulding" },
      { key: "cleanroom", label: "Cleanroom assembly", class: "ISO 8" },
      { key: "stainless", label: "Stainless steel instruments" },
    ],
    materials: ["TO_CONFIRM"],
    sterilisation: ["EtO via partner"],
    product_codes: [{ product_code: "HDQ", label: "Pessary, Vaginal", strength: 1 }],
    moq: { default_units: "TO_CONFIRM" },
    out_of_scope: ["Implantable devices", "Active electronic devices"],
  },
  sending: { sender_name: "Asha Rao", sender_title: "Partnerships", postal_address: "Plot 1, Pune 411001, India" },
};

describe.skipIf(!url)("fit check (db, fixtures)", () => {
  let sql: postgres.Sql;
  let tenantId = "";
  let gmail: import("@/lib/connectors/gmail-fake").FakeGmail;
  let L: {
    submit: typeof import("@/lib/intake/submit");
    extract: typeof import("@/lib/intake/extract");
    fit: typeof import("@/lib/intake/fit");
    reply: typeof import("@/lib/intake/reply");
    call: typeof import("@/lib/ai/call");
    fixture: typeof import("@/lib/ai/fixture-client");
    ai: typeof import("@/lib/ai");
    ex: typeof import("@/lib/ai/prompts/intake-extractor");
    fc: typeof import("@/lib/ai/prompts/fit-checker");
    fake: typeof import("@/lib/connectors/gmail-fake");
  };
  const deps = (agent: string) => ({
    client: L.fixture.fixtureClient(agent),
    models: { fast: "claude-haiku-5-5", smart: "claude-sonnet-5-5" },
    log: (row: import("@/lib/ai/call").AiCallRow) => L.ai.logAiCall(sql, row),
    withinBudget: async () => true,
  });
  const ids: Record<string, string> = {};
  let fitPrompt = "";

  async function intake(key: string, form: Record<string, unknown>) {
    const s = await L.submit.startIntake(sql, T, { form: { name: "Jane Doe", company: `${key} Co`, email: `jane@${key}.test`, country: "United States", ...form } }, { ip: null, turnstileOk: true });
    if (!s.ok) throw new Error(s.error);
    await L.submit.finishIntake(sql, s.intakeId, s.uploadSecret);
    await L.extract.extractIntake(sql, s.intakeId, { runExtractor: (i) => L.call.callAgent(L.ex.intakeExtractor, i, deps("intake-extractor")) });
    ids[key] = s.intakeId;
    return s.intakeId;
  }
  const check = (id: string) =>
    L.fit.fitCheckIntake(sql, id, {
      runFit: (i) => {
        fitPrompt = JSON.stringify(i);
        return L.call.callAgent(L.fc.fitChecker, i, deps("fit-checker"));
      },
    });
  const confirm = (id: string, verdict?: string) =>
    sql`update fit_checks set confirmed_verdict = coalesce(${verdict ?? null}, verdict), confirmed_at = now() where intake_id = ${id}`;

  beforeAll(async () => {
    vi.stubEnv("CONNECTOR_MODE", "fixture");
    vi.stubEnv("DATABASE_URL", url!);
    sql = postgres(url!, { prepare: false, max: 2, onnotice: () => {} });
    L = {
      submit: await import("@/lib/intake/submit"),
      extract: await import("@/lib/intake/extract"),
      fit: await import("@/lib/intake/fit"),
      reply: await import("@/lib/intake/reply"),
      call: await import("@/lib/ai/call"),
      fixture: await import("@/lib/ai/fixture-client"),
      ai: await import("@/lib/ai"),
      ex: await import("@/lib/ai/prompts/intake-extractor"),
      fc: await import("@/lib/ai/prompts/fit-checker"),
      fake: await import("@/lib/connectors/gmail-fake"),
    };
    const [t] = await sql<{ id: string }[]>`insert into tenants (slug, name, config) values (${T}, 'Maker', ${sql.json(config)}) returning id`;
    tenantId = t.id;
    await sql`insert into mailboxes (tenant_id, address, connected_at) values (${tenantId}, 'out@maker.example', now())`;
    gmail = new L.fake.FakeGmail("out@maker.example");
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql`delete from tenants where slug = ${T}`;
    await sql.end();
  });

  it("capability context lists refs and hides placeholders", () => {
    const ctx = L.fit.capabilityContext(config.capabilities, []);
    expect([...ctx.refs].sort()).toEqual(["HDQ", "cleanroom", "injection", "lsr", "none", "out_of_scope", "sterilisation", "stainless"].sort());
    expect(ctx.text).not.toContain("TO_CONFIRM");
    expect(ctx.text).toContain("Out of scope (never make): Implantable devices; Active electronic devices");
  });

  it("clear fit, partial with missing material, out-of-scope implant", async () => {
    await intake("speculum", { door: "range", product: "Single-use vaginal speculum, medium", quantity: "20000", sterile: "yes" });
    await intake("pessary", { door: "design", notes: "Ring pessary with support, sizes 1-8", quantity_per_year: "50000" });
    await intake("implant", { door: "design", notes: "Cementless hip stem implant, titanium", material: "Ti-6Al-4V" });

    expect(await check(ids.speculum)).toMatchObject({ status: "done", verdict: "fit", flagged: 0 });
    expect(fitPrompt).toContain("untrusted_data nonce="); // the spec reaches the model as data
    expect(fitPrompt).toContain("Liquid silicone rubber moulding"); // capabilities in the cached tenant block
    expect(await check(ids.pessary)).toMatchObject({ verdict: "partial" });
    expect(await check(ids.implant)).toMatchObject({ verdict: "no_fit" });
    expect(await check(ids.implant)).toEqual({ status: "skip" });

    const rows = await sql<{ company: string; verdict: string; brief: string; missing: string[]; status: string }[]>`
      select i.company, f.verdict, f.result->>'engineer_brief' brief, array(select jsonb_array_elements_text(f.result->'missing')) missing, i.status
      from fit_checks f join intakes i on i.id = f.intake_id where f.tenant_id = ${tenantId} order by i.company`;
    expect(rows.map((r) => [r.company, r.verdict, r.status])).toEqual([
      ["implant Co", "no_fit", "checked"],
      ["pessary Co", "partial", "checked"],
      ["speculum Co", "fit", "checked"],
    ]);
    expect(rows[0].brief).toBe(""); // no engineer brief for no_fit, whatever the model wrote
    expect(rows[1].missing[0]).toMatch(/silicone grade/);
    expect(rows[2].brief).toMatch(/20,000/);
  });

  it("confirmed verdicts become guarded Gmail drafts; overrides do not", async () => {
    expect(await L.reply.draftIntakeReply(sql, ids.speculum, { gmail: async () => gmail })).toMatchObject({ status: "skip", detail: "verdict not confirmed" });
    await confirm(ids.speculum);
    const r = await L.reply.draftIntakeReply(sql, ids.speculum, { gmail: async () => gmail });
    expect(r.status).toBe("in_gmail");
    const d = gmail.draft((r.detail as { draftId: string }).draftId)!;
    expect(d.headers.to).toBe("Jane Doe <jane@speculum.test>");
    expect(d.headers.subject).toBe("Your request to Maker Devices: Single-use vaginal speculum, medium");
    expect(d.headers["list-unsubscribe"]).toBeUndefined(); // an answer to their own request, not cold mail
    expect(d.text).toContain("Plot 1, Pune 411001, India");
    expect((await L.reply.draftIntakeReply(sql, ids.speculum, { gmail: async () => gmail })).status).toBe("skip");

    await confirm(ids.implant); // a decline is still only a draft for a person to send
    expect((await L.reply.draftIntakeReply(sql, ids.implant, { gmail: async () => gmail })).status).toBe("in_gmail");

    await confirm(ids.pessary, "fit"); // override
    expect(await L.reply.draftIntakeReply(sql, ids.pessary, { gmail: async () => gmail })).toMatchObject({ status: "skip", detail: expect.stringContaining("overridden") });
  });

  it("the guard blocks a reply that makes an unapproved regulatory claim", async () => {
    await sql`update fit_checks set confirmed_verdict = null, reply_draft_id = null, result = jsonb_set(result, '{draft_reply}', '"We are FDA approved and ISO certified, so this is easy."') where intake_id = ${ids.speculum}`;
    await confirm(ids.speculum);
    const r = await L.reply.draftIntakeReply(sql, ids.speculum, { gmail: async () => gmail });
    expect(r.status).toBe("blocked");
    const [f] = await sql<{ reply_guard: { rule: string }[] }[]>`select reply_guard from fit_checks where intake_id = ${ids.speculum}`;
    expect(f.reply_guard.map((g) => g.rule)).toContain("unsupported_regulatory_claim");
  });
});

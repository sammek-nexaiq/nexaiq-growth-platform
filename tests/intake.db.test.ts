/**
 * Spec intake (BUILD_PACK §4.3 "done when", on fixtures): both doors submit,
 * files arrive in chunks, the buyer and sales get emails, intake_spec is filled.
 * Needs a migrated TEST_DATABASE_URL.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const T = `int${Date.now()}`;
const OUTBOX = join(process.cwd(), ".outbox", "emails.jsonl");
const outboxLines = () => (existsSync(OUTBOX) ? readFileSync(OUTBOX, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { to: string; subject: string; text: string }) : []);

// A minimal valid one-page PDF.
const PDF = Buffer.from(
  "%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
);

describe.skipIf(!url)("intake (db, fixtures)", () => {
  let sql: postgres.Sql;
  let tenantId = "";
  let L: {
    submit: typeof import("@/lib/intake/submit");
    extract: typeof import("@/lib/intake/extract");
    notify: typeof import("@/lib/intake/notify");
    storage: typeof import("@/lib/storage");
    call: typeof import("@/lib/ai/call");
    fixture: typeof import("@/lib/ai/fixture-client");
    ai: typeof import("@/lib/ai");
    prompt: typeof import("@/lib/ai/prompts/intake-extractor");
  };
  const ctx = (ip = "203.0.113.7") => ({ ip, turnstileOk: true });
  const person = { name: "Jane Doe", company: "Acme Women's Health", email: "jane@acme.test", country: "United States" };
  const extract = (id: string) =>
    L.extract.extractIntake(sql, id, {
      runExtractor: (input) =>
        L.call.callAgent(L.prompt.intakeExtractor, input, {
          client: L.fixture.fixtureClient("intake-extractor"),
          models: { fast: "claude-haiku-5-5", smart: "claude-sonnet-5-5" },
          log: (row) => L.ai.logAiCall(sql, row),
          withinBudget: async () => true,
        }),
    });

  beforeAll(async () => {
    vi.stubEnv("CONNECTOR_MODE", "fixture");
    vi.stubEnv("DATABASE_URL", url!);
    vi.stubEnv("OPERATOR_EMAIL", "ops@nexaiq.test");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example");
    sql = postgres(url!, { prepare: false, max: 2, onnotice: () => {} });
    L = {
      submit: await import("@/lib/intake/submit"),
      extract: await import("@/lib/intake/extract"),
      notify: await import("@/lib/intake/notify"),
      storage: await import("@/lib/storage"),
      call: await import("@/lib/ai/call"),
      fixture: await import("@/lib/ai/fixture-client"),
      ai: await import("@/lib/ai"),
      prompt: await import("@/lib/ai/prompts/intake-extractor"),
    };
    const [t] = await sql<{ id: string }[]>`
      insert into tenants (slug, name, config) values (${T}, 'Maker', ${sql.json({ name: "Maker Devices", intake: { response_time_text: "within 2 working days", max_files: 5, max_file_mb: 25, notify: ["TO_CONFIRM sales inbox"] } })}) returning id`;
    tenantId = t.id;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql`delete from jobs where tenant_id = ${tenantId}`;
    await sql`delete from tenants where slug = ${T}`;
    await sql.end();
  });

  it("rejects a bad form, a failed Turnstile check and the honeypot", async () => {
    const bad = await L.submit.startIntake(sql, T, { form: { door: "range", ...person, email: "nope" } }, ctx());
    expect(bad).toMatchObject({ ok: false, status: 422, issues: { email: "A valid work email is required", product: expect.any(String) } });
    expect(await L.submit.startIntake(sql, T, { form: { door: "range", product: "x", ...person } }, { ip: null, turnstileOk: false })).toMatchObject({ ok: false, status: 400 });
    expect(await L.submit.startIntake(sql, T, { form: { door: "range", product: "x", ...person, website: "spam" } }, ctx())).toMatchObject({ ok: false });
    expect(await L.submit.startIntake(sql, T, { form: { door: "design", ...person }, files: [{ name: "virus.exe", mime: "x", bytes: 10 }] }, ctx())).toMatchObject({ ok: false, status: 422 });
    expect(await L.submit.startIntake(sql, T, { form: { door: "design", ...person }, files: [{ name: "big.step", mime: "x", bytes: 26 * 1024 * 1024 }] }, ctx())).toMatchObject({ ok: false, status: 422 });
  });

  it("range door: no files → received, extraction and emails queued, spec filled, emails sent once", async () => {
    const s = await L.submit.startIntake(sql, T, { form: { door: "range", product: "Single-use vaginal speculum, medium", quantity: "20000", sterile: "yes", sterilisation_method: "EtO", packaging: "individual peel pouch", target_date: "Q2 2027", ...person } }, ctx("198.51.100.1"));
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    expect(await L.submit.finishIntake(sql, s.intakeId, "wrong")).toMatchObject({ ok: false });
    expect(await L.submit.finishIntake(sql, s.intakeId, s.uploadSecret)).toEqual({ ok: true });
    expect(await L.submit.finishIntake(sql, s.intakeId, s.uploadSecret)).toEqual({ ok: true }); // a retry is harmless
    const jobs = await sql<{ type: string }[]>`select type from jobs where payload->>'intake_id' = ${s.intakeId} order by type`;
    expect(jobs.map((j) => j.type)).toEqual(["intake-extract", "intake-notify"]);

    expect(await extract(s.intakeId)).toMatchObject({ status: "done", missing: 0 });
    const [spec] = await sql<{ spec: { items: { description: string; quantity_first_order: number }[] }; missing: string[] }[]>`select spec, missing from intake_specs where intake_id = ${s.intakeId}`;
    expect(spec.spec.items[0]).toMatchObject({ description: "Single-use vaginal speculum, medium", quantity_first_order: 20000 });
    const [i] = await sql`select status from intakes where id = ${s.intakeId}`;
    expect(i.status).toBe("extracted");
    expect(await extract(s.intakeId)).toEqual({ status: "skip" });

    const before = outboxLines().length;
    expect(await L.notify.notifyIntake(sql, s.intakeId)).toEqual({ buyer: "sent", sales: "sent to 1" });
    const sent = outboxLines().slice(before);
    expect(sent.map((m) => m.to)).toEqual(["jane@acme.test", "ops@nexaiq.test"]);
    expect(sent[0].text).toContain("reply within 2 working days");
    expect(sent[1].text).toContain(`https://app.example/app/intake/${s.intakeId}`);
    expect(await L.notify.notifyIntake(sql, s.intakeId)).toEqual({ buyer: "already sent", sales: "already sent" });
    expect(outboxLines().length).toBe(before + 2);
  });

  it("design door: PDF and a 4 MB STEP file in chunks; PDF read by the model, STEP listed as not read", async () => {
    const step = Buffer.alloc(4 * 1024 * 1024 + 123, 7);
    const s = await L.submit.startIntake(
      sql,
      T,
      {
        form: { door: "design", quantity_per_year: "50000", quantity_first_order: "5000", sterile: "no", device_class: "Class II", notes: "Ring pessary with support, see drawing", ...person },
        files: [{ name: "pessary-drawing.pdf", mime: "application/pdf", bytes: PDF.length }, { name: "pessary.step", mime: "application/octet-stream", bytes: step.length }],
      },
      ctx("198.51.100.2"),
    );
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    const [pdf, cad] = s.files;
    const C = L.storage.CHUNK_BYTES;

    expect(await L.submit.uploadChunk(sql, s.intakeId, s.uploadSecret, pdf.id, 0, PDF)).toMatchObject({ ok: true, stored: PDF.length });
    expect(await L.submit.uploadChunk(sql, s.intakeId, s.uploadSecret, cad.id, C, step.subarray(C))).toMatchObject({ ok: false }); // gap refused
    expect(await L.submit.uploadChunk(sql, s.intakeId, s.uploadSecret, cad.id, 0, step.subarray(0, C))).toMatchObject({ ok: true, stored: C });
    expect(await L.submit.finishIntake(sql, s.intakeId, s.uploadSecret)).toMatchObject({ ok: false, error: "a file did not finish uploading" });
    expect(await L.submit.uploadChunk(sql, s.intakeId, s.uploadSecret, cad.id, 0, step.subarray(0, C))).toMatchObject({ ok: true, stored: C }); // retried chunk ignored
    expect(await L.submit.uploadChunk(sql, s.intakeId, s.uploadSecret, cad.id, C, step.subarray(C))).toMatchObject({ ok: true, stored: step.length });
    expect(await L.submit.uploadChunk(sql, s.intakeId, s.uploadSecret, cad.id, step.length, Buffer.from("x"))).toMatchObject({ ok: false }); // beyond declared size
    expect(await L.submit.finishIntake(sql, s.intakeId, s.uploadSecret)).toEqual({ ok: true });
    const [f] = await sql<{ storage_path: string }[]>`select storage_path from intake_files where id = ${cad.id}`;
    expect((await L.storage.readBlob(sql, f.storage_path))?.equals(step)).toBe(true);
    // Uploads are closed once received.
    expect(await L.submit.uploadChunk(sql, s.intakeId, s.uploadSecret, pdf.id, 0, PDF)).toMatchObject({ ok: false, error: "upload not open" });

    expect(await extract(s.intakeId)).toMatchObject({ status: "done", missing: 1, files_read: 1 });
    const files = await sql<{ filename: string; sent_to_model: boolean }[]>`select filename, sent_to_model from intake_files where intake_id = ${s.intakeId} order by filename`;
    expect(files).toEqual([{ filename: "pessary-drawing.pdf", sent_to_model: true }, { filename: "pessary.step", sent_to_model: false }]);
    const [spec] = await sql<{ spec: { file_summaries: { file: string; summary: string }[] } }[]>`select spec from intake_specs where intake_id = ${s.intakeId}`;
    expect(spec.spec.file_summaries).toContainEqual({ file: "pessary.step", summary: "file attached, not read" });
    const [call] = await sql<{ agent: string; status: string }[]>`select agent, status from ai_calls where ref_id = ${s.intakeId}`;
    expect(call).toEqual({ agent: "intake-extractor", status: "ok" });
  });

  it("outreach token links the intake to the firm; rate limit per network", async () => {
    const [f] = await sql<{ id: string }[]>`insert into firms (tenant_id, name, name_norm, domain) values (${tenantId}, 'Acme', 'acme', 'acme.test') returning id`;
    const [c] = await sql<{ id: string }[]>`insert into contacts (tenant_id, firm_id, full_name, email, email_status, source) values (${tenantId}, ${f.id}, 'Jane Doe', 'jane@acme.test', 'verified', 'manual') returning id`;
    const [seq] = await sql<{ id: string; intake_token: string }[]>`insert into outreach_sequences (tenant_id, firm_id, contact_id) values (${tenantId}, ${f.id}, ${c.id}) returning id, intake_token`;
    const s = await L.submit.startIntake(sql, T, { form: { door: "range", product: "x", ...person }, token: seq.intake_token }, ctx("198.51.100.3"));
    if (!s.ok) throw new Error(s.error);
    await L.submit.finishIntake(sql, s.intakeId, s.uploadSecret);
    const [i] = await sql`select firm_id, sequence_id, source from intakes where id = ${s.intakeId}`;
    expect(i).toEqual({ firm_id: f.id, sequence_id: seq.id, source: "outreach email" });
    expect(await sql`select 1 from pipeline_events where firm_id = ${f.id} and stage = 'intake'`).toHaveLength(1);

    for (let n = 0; n < 4; n++) await L.submit.startIntake(sql, T, { form: { door: "range", product: "x", ...person } }, ctx("198.51.100.3"));
    expect(await L.submit.startIntake(sql, T, { form: { door: "range", product: "x", ...person } }, ctx("198.51.100.3"))).toMatchObject({ ok: false, status: 429 });
  });
});

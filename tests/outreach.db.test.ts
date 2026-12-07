/**
 * Outreach end to end on a scripted Gmail (BUILD_PACK §4.2 "done when"):
 * a good firm → guarded draft in Gmail; sending it from Gmail → marked sent;
 * a reply is triaged; an unsubscribe suppresses and cancels follow-ups.
 * Needs a migrated TEST_DATABASE_URL.
 */
import type Anthropic from "@anthropic-ai/sdk";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { OutreachDraft } from "@/lib/ai/prompts/outreach-writer";

const url = process.env.TEST_DATABASE_URL;
const T = `out${Date.now()}`;
const APP = "https://app.example";

const config = {
  name: "Maker Devices",
  positioning: "A contract maker of gynaecology instruments in India.",
  ask: "Send us your specification for a free feasibility check.",
  approved_claims: [
    { id: "iso13485", text: "ISO 13485 certified", status: "approved" },
    { id: "us_brands", text: "Already manufactures for US medical brands (unnamed)", status: "to_confirm" },
  ],
  never_name: ["Sklar"],
  banned_phrases: ["I hope this finds you well"],
  proof_assets: [],
  sending: {
    sender_name: "Asha Rao",
    sender_title: "Partnerships",
    postal_address: "Plot 1, Industrial Area, Pune 411001, India",
    followup_days: [4, 10],
    recipient_office_hours: { timezone_default: "America/New_York", start: "00:00", end: "23:59", days: [1, 2, 3, 4, 5, 6, 7] },
  },
  budget: { monthly_ai_usd_cap: 50 },
};

/** A writer that answers like the model would, using the real research claim id. */
function writerClient(out: () => OutreachDraft, calls: { n: number }) {
  return {
    messages: {
      create: (async () => {
        calls.n++;
        return {
          id: "w", type: "message", role: "assistant", model: "claude-sonnet-5-5", stop_reason: "end_turn", stop_sequence: null,
          content: [{ type: "text", text: JSON.stringify(out()), citations: null }],
          usage: { input_tokens: 500, output_tokens: 120, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        } as unknown as Anthropic.Message;
      }) as unknown as Anthropic["messages"]["create"],
    },
  };
}

describe.skipIf(!url)("outreach (db, scripted Gmail)", () => {
  let sql: postgres.Sql;
  let tenantId = "";
  let mailbox: { id: string; tenant_id: string; address: string; history_id: string | null; daily_cap: number };
  const firms: Record<string, { firmId: string; claimId: string; contact: string }> = {};
  // Loaded after env stubs so lib/env picks them up.
  let L: {
    draft: typeof import("@/lib/outreach/draft");
    poll: typeof import("@/lib/outreach/poll");
    replies: typeof import("@/lib/outreach/replies");
    unsub: typeof import("@/lib/outreach/unsubscribe");
    drop: typeof import("@/lib/outreach/drop");
    call: typeof import("@/lib/ai/call");
    fixture: typeof import("@/lib/ai/fixture-client");
    ai: typeof import("@/lib/ai");
    prompts: { writer: typeof import("@/lib/ai/prompts/outreach-writer"); triage: typeof import("@/lib/ai/prompts/reply-triage"); drafter: typeof import("@/lib/ai/prompts/reply-drafter") };
    fake: typeof import("@/lib/connectors/gmail-fake");
    runner: typeof import("@/lib/jobs/runner");
    handlers: typeof import("@/lib/jobs/handlers");
  };
  let gmail: import("@/lib/connectors/gmail-fake").FakeGmail;
  const writerCalls = { n: 0 };
  let writerOut: () => OutreachDraft;

  const deps = () => ({
    gmail: async () => gmail,
    runWriter: (input: import("@/lib/ai").CallInput) =>
      L.call.callAgent(L.prompts.writer.outreachWriter, input, {
        client: writerClient(writerOut, writerCalls),
        models: { fast: "claude-haiku-5-5", smart: "claude-sonnet-5-5" },
        log: (row) => L.ai.logAiCall(sql, row),
        withinBudget: async () => true,
      }),
  });
  const agentDeps = (agent: string) => ({ client: L.fixture.fixtureClient(agent), models: { fast: "claude-haiku-5-5", smart: "claude-sonnet-5-5" }, log: (row: import("@/lib/ai/call").AiCallRow) => L.ai.logAiCall(sql, row), withinBudget: async () => true });
  const triage = (id: string) => L.replies.triageReply(sql, id, { runTriage: (i) => L.call.callAgent(L.prompts.triage.replyTriage, i, agentDeps("reply-triage")) });

  async function addFirm(key: string, domain: string, contact: string) {
    const [f] = await sql<{ id: string }[]>`insert into firms (tenant_id, name, name_norm, country, domain) values (${tenantId}, ${key}, ${key.toLowerCase()}, 'US', ${domain}) returning id`;
    const [c] = await sql<{ id: string }[]>`
      insert into research_claims (tenant_id, firm_id, claim, category, url, quote, quote_verified, confidence)
      values (${tenantId}, ${f.id}, 'Launched a single-use speculum range in 2026', 'recent_launch', ${`https://${domain}/`}, 'new single-use speculum range', true, 0.9) returning id::text`;
    await sql`insert into contacts (tenant_id, firm_id, full_name, title, role_bucket, email, email_status, source) values (${tenantId}, ${f.id}, 'Jane Doe', 'Sourcing Manager', 'sourcing', ${contact}, 'verified', 'team_page')`;
    await sql`insert into contacts (tenant_id, firm_id, full_name, title, role_bucket, email, email_status, source) values (${tenantId}, ${f.id}, 'Bob Roe', 'CEO', 'executive', ${`bob@${domain}`}, 'verified', 'team_page')`;
    await sql`insert into review_decisions (tenant_id, firm_id, decision) values (${tenantId}, ${f.id}, 'good')`;
    firms[key] = { firmId: f.id, claimId: c.id, contact };
    return f.id;
  }

  const goodDraft = (key: string) => () => ({
    subject: "Second source for your speculum range",
    body: `Hi Jane, I saw ${key} launched a single-use speculum range this year. We are an ISO 13485 certified maker of gynaecology instruments and could be a second source. Send us your specification for a free feasibility check: ${APP}/rfq/${T}?t=x`,
    fact_claim_id: Number(firms[key].claimId),
    tenant_claim_ids: ["iso13485"],
  });

  const msgs = (firmId: string) =>
    sql<{ id: string; step: number; status: string; due_at: Date; gmail_draft_id: string | null; gmail_thread_id: string | null; sent_body: string | null; note: string | null }[]>`
      select m.id, m.step, m.status, m.due_at, m.gmail_draft_id, m.gmail_thread_id, m.sent_body, m.note from outreach_messages m join outreach_sequences s on s.id = m.sequence_id
      where s.firm_id = ${firmId} order by m.step`;

  beforeAll(async () => {
    vi.stubEnv("CONNECTOR_MODE", "fixture");
    vi.stubEnv("DATABASE_URL", url!);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", APP);
    sql = postgres(url!, { prepare: false, max: 2, onnotice: () => {} });
    L = {
      draft: await import("@/lib/outreach/draft"),
      poll: await import("@/lib/outreach/poll"),
      replies: await import("@/lib/outreach/replies"),
      unsub: await import("@/lib/outreach/unsubscribe"),
      drop: await import("@/lib/outreach/drop"),
      call: await import("@/lib/ai/call"),
      fixture: await import("@/lib/ai/fixture-client"),
      ai: await import("@/lib/ai"),
      prompts: { writer: await import("@/lib/ai/prompts/outreach-writer"), triage: await import("@/lib/ai/prompts/reply-triage"), drafter: await import("@/lib/ai/prompts/reply-drafter") },
      fake: await import("@/lib/connectors/gmail-fake"),
      runner: await import("@/lib/jobs/runner"),
      handlers: await import("@/lib/jobs/handlers"),
    };
    const [t] = await sql<{ id: string }[]>`insert into tenants (slug, name, config) values (${T}, 'Maker', ${sql.json(config)}) returning id`;
    tenantId = t.id;
    [mailbox] = await sql`insert into mailboxes (tenant_id, address, daily_cap, connected_at) values (${tenantId}, 'out@maker.example', 10, now())
                          returning id, tenant_id, address, history_id, daily_cap`;
    gmail = new L.fake.FakeGmail("out@maker.example");
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql`delete from jobs where tenant_id = ${tenantId}`;
    await sql`delete from tenants where slug = ${T}`;
    await sql.end();
  });

  it("good firm → guarded step-1 draft in Gmail (headers, signature, opt-out), once", async () => {
    const firmId = await addFirm("Acme", "acme.test", "jane@acme.test");
    writerOut = goodDraft("Acme");
    const start = await L.draft.startSequence(sql, firmId);
    expect(start.status).toBe("started");
    const [seq] = await sql<{ contact: string }[]>`select c.email contact from outreach_sequences s join contacts c on c.id = s.contact_id where s.firm_id = ${firmId}`;
    expect(seq.contact).toBe("jane@acme.test"); // sourcing beats executive
    expect((await L.draft.startSequence(sql, firmId)).status).toBe("exists");

    const msgId = (start as { messageId: string }).messageId;
    const res = await L.draft.draftMessage(sql, msgId, deps());
    expect(res.status).toBe("in_gmail");
    const draft = gmail.draft((res as { draftId: string }).draftId)!;
    expect(draft.headers.to).toBe("Jane Doe <jane@acme.test>");
    expect(draft.headers["list-unsubscribe"]).toMatch(new RegExp(`^<${APP}/u/[a-f0-9]+/one-click>, <mailto:out@maker.example\\?subject=unsubscribe>$`));
    expect(draft.headers["list-unsubscribe-post"]).toBe("List-Unsubscribe=One-Click");
    expect(draft.text).toContain("Plot 1, Industrial Area, Pune");
    expect(draft.text).toMatch(new RegExp(`${APP}/u/[a-f0-9]+ and we will not write again`));

    const [g] = await sql<{ passed: boolean }[]>`select passed from guard_results where message_id = ${msgId}`;
    expect(g.passed).toBe(true);
    const [call] = await sql<{ agent: string; prompt_version: string; status: string }[]>`select agent, prompt_version, status from ai_calls where ref_id = ${msgId}`;
    expect(call).toEqual({ agent: "outreach-writer", prompt_version: "outreach-writer@1", status: "ok" });

    // Re-run: no second model call, no second Gmail draft.
    expect((await L.draft.draftMessage(sql, msgId, deps())).status).toBe("skip");
    expect(writerCalls.n).toBe(1);
    expect(gmail.draftIds()).toHaveLength(1);
  });

  it("sending it from Gmail marks it sent and dates the follow-ups", async () => {
    const { firmId } = firms.Acme;
    await L.poll.pollMailbox(sql, mailbox, gmail); // first poll records the history baseline
    [mailbox] = await sql`select id, tenant_id, address, history_id, daily_cap from mailboxes where id = ${mailbox.id}`;
    const [step1] = await msgs(firmId);
    gmail.send(step1.gmail_draft_id!, { text: "Hi Jane, edited by Asha before sending.\n--\nAsha Rao" });

    const out = await L.poll.pollMailbox(sql, mailbox, gmail);
    expect(out).toMatchObject({ sent: 1, deleted: 0 });
    const [m1, m2, m3] = await msgs(firmId);
    expect(m1.status).toBe("sent");
    expect(m1.sent_body).toBe("Hi Jane, edited by Asha before sending.");
    const days = (d: Date) => Math.round((d.getTime() - Date.now()) / 86_400_000);
    expect([days(m2.due_at), days(m3.due_at)]).toEqual([4, 10]);
    const [ev] = await sql`select stage from pipeline_events where firm_id = ${firmId} and stage = 'contacted'`;
    expect(ev).toBeTruthy();

    // Step 2 when due: same thread, "Re:" subject.
    writerOut = () => ({ subject: "Following up", body: "Hi Jane, a short follow-up: we are ISO 13485 certified and happy to review a drawing.", fact_claim_id: null, tenant_claim_ids: ["iso13485"] });
    await sql`update outreach_messages set due_at = now() - interval '1 minute' where id = ${m2.id}`;
    const r2 = await L.draft.draftMessage(sql, m2.id, deps());
    expect(r2.status).toBe("in_gmail");
    const d2 = gmail.draft((r2 as { draftId: string }).draftId)!;
    expect(d2.threadId).toBe(m1.gmail_thread_id);
    expect(d2.headers.subject).toBe("Re: Second source for your speculum range");
    expect(d2.headers["in-reply-to"]).toMatch(/^<.+@mail\.gmail\.com>$/);
  });

  it("a reply is triaged; interested → follow-ups cancelled, suggested reply drafted in the thread", async () => {
    const { firmId } = firms.Acme;
    const [m1] = await msgs(firmId);
    gmail.receive(m1.gmail_thread_id!, "Jane Doe <jane@acme.test>", "Could you send me samples of the speculum? What is the lead time?\n\nOn Tue, Asha wrote:\n> Hi Jane");
    const out = await L.poll.pollMailbox(sql, mailbox, gmail);
    expect(out.replies).toBe(1);
    const [reply] = await sql<{ id: string; body_text: string }[]>`select id, body_text from replies where tenant_id = ${tenantId}`;
    expect(reply.body_text).toBe("Could you send me samples of the speculum? What is the lead time?");
    expect(await sql`select 1 from jobs where type = 'reply-triage' and idempotency_key = ${`reply-triage:${reply.id}`}`).toHaveLength(1);

    expect(await triage(reply.id)).toEqual({ label: "interested" });
    const [, m2, m3] = await msgs(firmId);
    expect([m2.status, m3.status]).toEqual(["cancelled", "cancelled"]);
    expect(await sql`select 1 from jobs where type = 'gmail-drop-drafts' and tenant_id is null and payload->'message_ids' ? ${m2.id}`).toHaveLength(1);
    expect(await sql`select 1 from pipeline_events where firm_id = ${firmId} and stage = 'replied'`).toHaveLength(1);

    const res = await L.replies.draftReply(sql, reply.id, { gmail: async () => gmail, runDrafter: (i) => L.call.callAgent(L.prompts.drafter.replyDrafter, i, agentDeps("reply-drafter")) });
    expect(res.status).toBe("in_gmail");
    const [r] = await sql<{ suggested_draft_id: string; needs_human_input: string[] }[]>`select suggested_draft_id, needs_human_input from replies where id = ${reply.id}`;
    expect(r.needs_human_input).toEqual(["sample terms", "lead time"]);
    const d = gmail.draft(r.suggested_draft_id)!;
    expect(d.threadId).toBe(m1.gmail_thread_id);
    expect(d.headers.to).toBe("jane@acme.test");
  });

  it("an unsubscribe reply is suppressed by code at once and cancels follow-ups", async () => {
    const firmId = await addFirm("Beta", "beta.test", "jane@beta.test");
    writerOut = goodDraft("Beta");
    const s = await L.draft.startSequence(sql, firmId);
    const d = await L.draft.draftMessage(sql, (s as { messageId: string }).messageId, deps());
    gmail.send((d as { draftId: string }).draftId);
    await L.poll.pollMailbox(sql, mailbox, gmail);
    const [m1] = await msgs(firmId);
    gmail.receive(m1.gmail_thread_id!, "jane@beta.test", "Please remove me from your list.");
    const out = await L.poll.pollMailbox(sql, mailbox, gmail);
    expect(out.optOuts).toBe(1);
    const sup = await sql<{ kind: string; value: string }[]>`select kind, value from suppressions where tenant_id = ${tenantId} order by kind`;
    expect(sup).toEqual([{ kind: "domain", value: "beta.test" }, { kind: "email", value: "jane@beta.test" }]);
    const [, m2, m3] = await msgs(firmId);
    expect([m2.status, m3.status]).toEqual(["cancelled", "cancelled"]);
    const [seq] = await sql`select status from outreach_sequences where firm_id = ${firmId}`;
    expect(seq.status).toBe("stopped");
    const [r] = await sql`select label, triage_source from replies where from_email = 'jane@beta.test'`;
    expect(r).toEqual({ label: "unsubscribe", triage_source: "keyword" });
    // Anyone else at that domain is now blocked by the guard too.
    expect((await L.draft.startSequence(sql, firmId)).status).toBe("exists");
  });

  it("the /u/[token] link suppresses, cancels pending messages and queues removal of the Gmail draft", async () => {
    const firmId = await addFirm("Gamma", "gamma.test", "jane@gamma.test");
    writerOut = goodDraft("Gamma");
    const s = await L.draft.startSequence(sql, firmId);
    await L.draft.draftMessage(sql, (s as { messageId: string }).messageId, deps());
    const [seq] = await sql<{ unsubscribe_token: string }[]>`select unsubscribe_token from outreach_sequences where firm_id = ${firmId}`;
    expect(await L.unsub.unsubscribeByToken(sql, "nothex!", "page")).toBe(false);
    expect(await L.unsub.unsubscribeByToken(sql, seq.unsubscribe_token, "one-click")).toBe(true);
    expect((await msgs(firmId)).map((m) => m.status)).toEqual(["cancelled", "cancelled", "cancelled"]);
    const [job] = await sql<{ payload: { message_ids: string[] }; id: string }[]>`select id, payload from jobs where type = 'gmail-drop-drafts' and payload->'message_ids' ? ${(s as { messageId: string }).messageId}`;
    expect(job).toBeTruthy();
    // The drop job deletes the draft from Gmail.
    const [m1] = await msgs(firmId);
    expect(gmail.draftIds()).toContain(m1.gmail_draft_id);
    expect(await L.drop.dropDrafts(sql, job.payload.message_ids, async () => gmail)).toBe(1);
    expect(gmail.draftIds()).not.toContain(m1.gmail_draft_id);
  });

  it("guard blocks a draft that names a customer; bounce marks the contact invalid", async () => {
    const firmId = await addFirm("Delta", "delta.test", "jane@delta.test");
    writerOut = () => ({ ...goodDraft("Delta")(), body: `Hi Jane, like Sklar we need a second source. ${APP}/rfq/x` });
    const s = await L.draft.startSequence(sql, firmId);
    const res = await L.draft.draftMessage(sql, (s as { messageId: string }).messageId, deps());
    expect(res.status).toBe("blocked");
    expect((res as { failures: { rule: string }[] }).failures.map((f) => f.rule)).toEqual(["never_name"]);
    const [m1] = await msgs(firmId);
    expect(m1.status).toBe("blocked");

    // Bounce on another firm's thread.
    const epsilon = await addFirm("Eps", "eps.test", "jane@eps.test");
    writerOut = goodDraft("Eps");
    const s2 = await L.draft.startSequence(sql, epsilon);
    const d = await L.draft.draftMessage(sql, (s2 as { messageId: string }).messageId, deps());
    gmail.send((d as { draftId: string }).draftId);
    await L.poll.pollMailbox(sql, mailbox, gmail);
    const [e1] = await msgs(epsilon);
    gmail.receive(e1.gmail_thread_id!, "Mail Delivery Subsystem <mailer-daemon@googlemail.com>", "Address not found. Your message wasn't delivered.");
    await L.poll.pollMailbox(sql, mailbox, gmail);
    const [rep] = await sql<{ id: string }[]>`select id from replies where gmail_thread_id = ${e1.gmail_thread_id}`;
    expect(await triage(rep.id)).toEqual({ label: "bounce" });
    const [c] = await sql`select email_status from contacts where email = 'jane@eps.test'`;
    expect(c.email_status).toBe("invalid");
  });

  it("kill switch cancels drafting jobs but not polling", async () => {
    await sql`update tenants set outreach_paused = true where id = ${tenantId}`;
    const mk = (type: string, key: string) =>
      sql<import("@/lib/jobs/queue").Job[]>`insert into jobs (tenant_id, type, payload, idempotency_key, status) values (${tenantId}, ${type}, '{}', ${key}, 'running') returning *`;
    const [j1] = await mk("outreach-draft", `t-${T}-1`);
    expect(await L.runner.runJob(sql, j1, L.handlers.handlers, new AbortController().signal)).toBe("cancelled");
    const [j2] = await mk("followups", `t-${T}-2`);
    expect(await L.runner.runJob(sql, j2, L.handlers.handlers, new AbortController().signal)).toBe("cancelled");
    const [j3] = await mk("gmail-poll", `t-${T}-3`);
    expect(await L.runner.runJob(sql, j3, L.handlers.handlers, new AbortController().signal)).toBe("done");
    await sql`update tenants set outreach_paused = false where id = ${tenantId}`;
  });
});

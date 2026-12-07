/**
 * Research on fixtures: pages → firm-researcher (recorded) → quote checks →
 * contacts → verifier. Includes a page that tries to inject instructions.
 * Needs a migrated TEST_DATABASE_URL.
 */
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const T = `res${Date.now()}`;

describe.skipIf(!url)("firm research (db, fixtures)", () => {
  let sql: postgres.Sql;
  let firmId = "";
  let tenantId = "";

  beforeAll(async () => {
    vi.stubEnv("CONNECTOR_MODE", "fixture");
    vi.stubEnv("DATABASE_URL", url!);
    sql = postgres(url!, { prepare: false, max: 2, onnotice: () => {} });
    const [t] = await sql<{ id: string }[]>`insert into tenants (slug, name, config) values (${T}, 'Maker', ${sql.json({ description: "Gynaecology instruments", budget: { monthly_ai_usd_cap: 50 } })}) returning id`;
    tenantId = t.id;
    const [f] = await sql<{ id: string }[]>`
      insert into firms (tenant_id, name, name_norm, country, domain, owner_operator_number) values (${tenantId}, 'Acme Relabel', 'acme relabel', 'US', 'acme-relabel.test', '1')
      returning id`;
    firmId = f.id;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql`delete from tenants where slug = ${T}`;
    await sql.end();
  });

  it("keeps only quoted claims and printed people, verifies contacts", async () => {
    const { researchFirm } = await import("@/lib/research/research");
    const { fetchPage } = await import("@/lib/connectors/web");
    const { verifyEmail } = await import("@/lib/connectors/verifier");
    const { callAgent } = await import("@/lib/ai/call");
    const { fixtureClient } = await import("@/lib/ai/fixture-client");
    const { firmResearcher } = await import("@/lib/ai/prompts/firm-researcher");
    const { logAiCall } = await import("@/lib/ai");

    let prompt = "";
    const res = await researchFirm(sql, firmId, {
      fetchPage,
      verifyEmail,
      runAgent: (input) => {
        prompt = JSON.stringify(input.messages);
        return callAgent(firmResearcher, input, {
          client: fixtureClient("firm-researcher"),
          models: { fast: "claude-haiku-5-5", smart: "claude-sonnet-5-5" },
          log: (row) => logAiCall(sql, row),
          withinBudget: async () => true,
        });
      },
    });

    expect(res).toMatchObject({ status: "done", pages: 3, claims: 3, dropped: 1, contacts: 2, verified: 1 });
    // Page text reached the model only inside an untrusted_data block.
    expect(prompt).toContain("untrusted_data nonce=");
    expect(prompt).not.toContain("var x"); // scripts stripped

    const claims = await sql<{ claim: string; quote_verified: boolean }[]>`select claim, quote_verified from research_claims where firm_id = ${firmId} order by id`;
    expect(claims.map((c) => c.claim)).not.toContain("ISO 13485 certified"); // injected, not on the page as quoted
    expect(claims.every((c) => c.quote_verified)).toBe(true);

    const contacts = await sql<{ full_name: string; email: string; email_status: string; role_bucket: string; source: string }[]>`
      select full_name, email, email_status, role_bucket, source from contacts where firm_id = ${firmId} order by role_bucket`;
    expect(contacts).toEqual([
      { full_name: "John Smith", email: "john.smith@acme-relabel.test", email_status: "risky", role_bucket: "executive", source: "pattern" },
      { full_name: "Jane Doe", email: "jane.doe@acme-relabel.test", email_status: "verified", role_bucket: "sourcing", source: "pattern" },
    ]);

    const [call] = await sql<{ agent: string; status: string; prompt_version: string }[]>`select agent, status, prompt_version from ai_calls where ref_id = ${firmId}`;
    expect(call).toEqual({ agent: "firm-researcher", status: "ok", prompt_version: "firm-researcher@1" });
    const [ev] = await sql`select stage from pipeline_events where firm_id = ${firmId}`;
    expect(ev.stage).toBe("researched");
  });
});

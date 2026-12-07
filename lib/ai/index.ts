import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type postgres from "postgres";
import { env } from "../env";
import { tenantConfigSchema } from "../tenant/config";
import { callAgent, type AgentSpec, type AiCallRow, type CallDeps, type CallInput, type CallResult } from "./call";
import { fixtureClient } from "./fixture-client";

export type { AgentSpec, CallInput, CallResult };

/** Insert one ai_calls row; returns its id. */
export async function logAiCall(sql: postgres.Sql, row: AiCallRow): Promise<string> {
  const [r] = await sql<{ id: string }[]>`
    insert into ai_calls ${sql(row, "tenant_id", "agent", "model", "prompt_version", "input_hash", "input_tokens",
      "output_tokens", "cache_read_tokens", "cost_usd", "latency_ms", "status", "error", "ref_table", "ref_id")}
    returning id`;
  return r.id;
}

/** Month-to-date AI spend for a tenant, in USD. */
export async function monthSpendUsd(sql: postgres.Sql, tenantId: string): Promise<number> {
  const [r] = await sql<{ usd: string | null }[]>`
    select sum(cost_usd) as usd from ai_calls
    where tenant_id = ${tenantId} and created_at >= date_trunc('month', now())`;
  return Number(r?.usd ?? 0);
}

/** Budget guard (BUILD_PACK §5): blocks at 100% of the tenant's monthly cap. */
export async function withinBudget(sql: postgres.Sql, tenantId: string | null): Promise<boolean> {
  if (!tenantId) return true;
  const [t] = await sql<{ config: unknown }[]>`select config from tenants where id = ${tenantId}`;
  if (!t) return false;
  const cap = tenantConfigSchema.safeParse(t.config).data?.budget.monthly_ai_usd_cap ?? 50;
  return (await monthSpendUsd(sql, tenantId)) < cap;
}

let anthropic: Anthropic | undefined;

/** True when agents can run: a live API key, or recorded responses in fixture mode. */
export function aiConfigured(): boolean {
  return env().CONNECTOR_MODE === "fixture" || !!env().ANTHROPIC_API_KEY;
}

export function defaultDeps(sql: postgres.Sql, agent?: string): CallDeps {
  const fixture = env().CONNECTOR_MODE === "fixture" && agent;
  if (!fixture) anthropic ??= new Anthropic({ apiKey: env().ANTHROPIC_API_KEY });
  return {
    client: fixture ? fixtureClient(agent) : anthropic!,
    models: { fast: env().MODEL_FAST, smart: env().MODEL_SMART },
    log: (row) => logAiCall(sql, row),
    withinBudget: (tenantId) => withinBudget(sql, tenantId),
  };
}

export function runAgent<T>(sql: postgres.Sql, spec: AgentSpec<T>, input: CallInput): Promise<CallResult<T>> {
  return callAgent(spec, input, defaultDeps(sql, spec.agent));
}

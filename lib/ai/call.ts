import { createHash } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { estimateCostUsd } from "./pricing";
import { UNTRUSTED_RULE } from "./untrusted";

/**
 * One structured model call (CLAUDE.md rules 3 and 7).
 *
 * - Output is constrained with structured outputs (`output_config.format`, JSON schema
 *   generated from the agent's zod schema) and then validated with zod.
 *   Forced `tool_choice` is not used: claude-sonnet-5-5 rejects it with a 400.
 * - On validation failure: one retry with the error appended, then `invalid_output`.
 * - Every attempt writes one `ai_calls` row, whatever the outcome.
 * - No `temperature`: current models reject non-default sampling values.
 */

export type ModelTier = "fast" | "smart";

export type AgentSpec<T> = {
  agent: string; // e.g. "firm-researcher"
  promptVersion: string; // e.g. "firm-researcher@1"
  tier: ModelTier;
  system: string;
  output: z.ZodType<T>;
  maxTokens?: number;
  effort?: "low" | "medium" | "high";
};

export type CallInput = {
  tenantId: string | null;
  /** Tenant facts, sent as a separate cached system block. */
  tenantContext?: string;
  messages: Anthropic.MessageParam[];
  ref?: { table: string; id: string };
};

export type AiCallRow = {
  tenant_id: string | null;
  agent: string;
  model: string;
  prompt_version: string;
  input_hash: string;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cost_usd: number | null;
  latency_ms: number | null;
  status: "ok" | "invalid_output" | "error" | "budget_blocked";
  error: string | null;
  ref_table: string | null;
  ref_id: string | null;
};

export type CallDeps = {
  client: { messages: { create: Anthropic["messages"]["create"] } };
  models: Record<ModelTier, string>;
  /** Writes one ai_calls row and returns its id. */
  log: (row: AiCallRow) => Promise<string>;
  /** False when the tenant's monthly AI budget is used up. */
  withinBudget: (tenantId: string | null) => Promise<boolean>;
  now?: () => number;
};

export type CallResult<T> =
  | { ok: true; data: T; aiCallId: string }
  | { ok: false; status: AiCallRow["status"]; error: string; aiCallId: string };

/** Zod → JSON schema accepted by structured outputs (closed objects, no $schema). */
export function toOutputSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { target: "draft-2020-12", io: "output" }) as Record<string, unknown>;
  delete json.$schema;
  const close = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(close);
    if (!node || typeof node !== "object") return;
    const obj = node as Record<string, unknown>;
    if (obj.type === "object") obj.additionalProperties = false;
    Object.values(obj).forEach(close);
  };
  close(json);
  return json;
}

export function hashInput(parts: unknown): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export async function callAgent<T>(spec: AgentSpec<T>, input: CallInput, deps: CallDeps): Promise<CallResult<T>> {
  const model = deps.models[spec.tier];
  const now = deps.now ?? Date.now;
  const base = {
    tenant_id: input.tenantId,
    agent: spec.agent,
    model,
    prompt_version: spec.promptVersion,
    ref_table: input.ref?.table ?? null,
    ref_id: input.ref?.id ?? null,
  };
  const inputHash = hashInput({ model, v: spec.promptVersion, ctx: input.tenantContext ?? null, m: input.messages });
  const empty = { input_tokens: null, output_tokens: null, cache_read_tokens: null, cost_usd: null, latency_ms: null };

  if (!(await deps.withinBudget(input.tenantId))) {
    const id = await deps.log({ ...base, ...empty, input_hash: inputHash, status: "budget_blocked", error: "monthly AI budget reached" });
    return { ok: false, status: "budget_blocked", error: "monthly AI budget reached", aiCallId: id };
  }

  const system: Anthropic.TextBlockParam[] = [{ type: "text", text: `${spec.system}\n\n${UNTRUSTED_RULE}`, cache_control: { type: "ephemeral" } }];
  if (input.tenantContext) system.push({ type: "text", text: input.tenantContext, cache_control: { type: "ephemeral" } });

  const outputSchema = toOutputSchema(spec.output);
  let messages = [...input.messages];
  let last: CallResult<T> | undefined;

  for (let attempt = 1; attempt <= 2; attempt++) {
    const started = now();
    let res: Anthropic.Message;
    try {
      res = (await deps.client.messages.create({
        model,
        max_tokens: spec.maxTokens ?? 4096,
        system,
        messages,
        output_config: { format: { type: "json_schema", schema: outputSchema }, ...(spec.effort ? { effort: spec.effort } : {}) },
      })) as Anthropic.Message;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const id = await deps.log({ ...base, ...empty, latency_ms: now() - started, input_hash: inputHash, status: "error", error: msg.slice(0, 1000) });
      return { ok: false, status: "error", error: msg, aiCallId: id };
    }

    const latency = now() - started;
    const usage = {
      input_tokens: res.usage.input_tokens,
      output_tokens: res.usage.output_tokens,
      cache_read_tokens: res.usage.cache_read_input_tokens ?? null,
      cost_usd: estimateCostUsd(model, res.usage),
      latency_ms: latency,
    };

    if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens") {
      const err = `stop_reason=${res.stop_reason}`;
      const id = await deps.log({ ...base, ...usage, input_hash: inputHash, status: "error", error: err });
      return { ok: false, status: "error", error: err, aiCallId: id };
    }

    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    let problem: string;
    try {
      const parsed = spec.output.safeParse(JSON.parse(text));
      if (parsed.success) {
        const id = await deps.log({ ...base, ...usage, input_hash: inputHash, status: "ok", error: null });
        return { ok: true, data: parsed.data, aiCallId: id };
      }
      problem = z.prettifyError(parsed.error);
    } catch {
      problem = "response was not valid JSON";
    }

    const id = await deps.log({ ...base, ...usage, input_hash: inputHash, status: "invalid_output", error: problem.slice(0, 1000) });
    last = { ok: false, status: "invalid_output", error: problem, aiCallId: id };
    messages = [
      ...messages,
      { role: "assistant", content: text || "(empty)" },
      { role: "user", content: `Your output failed validation:\n${problem}\nReturn corrected JSON that matches the schema.` },
    ];
  }
  return last!;
}

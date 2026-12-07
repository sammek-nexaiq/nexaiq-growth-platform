import "server-only";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";

/**
 * Recorded model responses for CONNECTOR_MODE=fixture (local runs, e2e, evals
 * in CI). tests/fixtures/ai/<agent>/<name>.json holds the JSON output; the
 * first file whose <name> appears in the request text is used, else default.json.
 * The response passes through the same zod validation and code checks as a live one.
 */
export function fixtureClient(agent: string): { messages: { create: Anthropic["messages"]["create"] } } {
  const dir = join(process.cwd(), "tests", "fixtures", "ai", agent);
  const create = async (body: Anthropic.MessageCreateParams) => {
    const text = JSON.stringify(body.messages);
    let files: string[] = [];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    } catch {
      throw new Error(`no AI fixtures for ${agent}`);
    }
    const match = files.filter((f) => f !== "default.json").find((f) => text.includes(f.slice(0, -5))) ?? (files.includes("default.json") ? "default.json" : null);
    if (!match) throw new Error(`no AI fixture matches this ${agent} request`);
    const out = readFileSync(join(dir, match), "utf8");
    return {
      id: `fixture_${agent}`,
      type: "message",
      role: "assistant",
      model: String(body.model),
      content: [{ type: "text", text: out, citations: null }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: Math.ceil(text.length / 4), output_tokens: Math.ceil(out.length / 4), cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    } as unknown as Anthropic.Message;
  };
  return { messages: { create: create as unknown as Anthropic["messages"]["create"] } };
}

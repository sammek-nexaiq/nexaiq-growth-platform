import "server-only";
import type postgres from "postgres";
import type { CallInput, CallResult } from "../ai";
import type { FitCheck } from "../ai/prompts/fit-checker";
import { wrapUntrusted } from "../ai/untrusted";

/**
 * Fit check (BUILD_PACK §4.4): intake_spec against config.capabilities.
 * Code checks after the model: every reason must cite a capability that
 * exists (unknown refs are flagged), and no_fit carries no engineer brief.
 */
type Capabilities = {
  processes?: { key: string; label: string; notes?: string; class?: string }[];
  materials?: string[];
  sterilisation?: string[];
  product_codes?: { product_code: string; label?: string; strength: number }[];
  moq?: Record<string, unknown>;
  capacity_notes?: string;
  out_of_scope?: string[];
};

const real = (v: unknown) => !(typeof v === "string" && /^TO_[A-Z_]+/.test(v.trim()));

/** Capability block for the model, and the refs a reason may cite. */
export function capabilityContext(cap: Capabilities, claims: { id: string; text: string }[]): { text: string; refs: Set<string> } {
  const refs = new Set<string>(["none"]);
  const lines: string[] = [];
  const procs = (cap.processes ?? []).filter((p) => real(p.key));
  lines.push("Processes:");
  for (const p of procs) {
    refs.add(p.key);
    const extra = [p.notes, p.class].filter((x) => x && real(x)).join("; ");
    lines.push(`- [${p.key}] ${p.label}${extra ? ` (${extra})` : ""}`);
  }
  const mats = (cap.materials ?? []).filter(real);
  lines.push(`Materials: ${mats.length ? mats.join(", ") : "not listed yet (treat material questions as needing engineer confirmation)"}`);
  if (mats.length) refs.add("materials");
  const ster = (cap.sterilisation ?? []).filter(real);
  lines.push(`Sterilisation: ${ster.length ? ster.join(", ") : "not listed yet"}`);
  if (ster.length) refs.add("sterilisation");
  const codes = (cap.product_codes ?? []).filter((c) => /^[A-Z]{3}$/.test(c.product_code));
  if (codes.length) {
    lines.push("FDA product codes made today (code: device, strength 0-1):");
    for (const c of codes) {
      refs.add(c.product_code);
      lines.push(`- [${c.product_code}] ${c.label ?? ""} (${c.strength})`);
    }
  }
  const moq = Object.entries(cap.moq ?? {}).filter(([, v]) => real(v));
  lines.push(`MOQ: ${moq.length ? moq.map(([k, v]) => `${k} ${v}`).join(", ") : "not stated"}`);
  if (moq.length) refs.add("moq");
  if (cap.capacity_notes && real(cap.capacity_notes)) lines.push(`Capacity: ${cap.capacity_notes}`);
  const oos = (cap.out_of_scope ?? []).filter(real);
  lines.push(`Out of scope (never make): ${oos.join("; ") || "none listed"}`);
  if (oos.length) refs.add("out_of_scope");
  if (claims.length) lines.push(`Approved claims:\n${claims.map((c) => `- [${c.id}] ${c.text}`).join("\n")}`);
  return { text: lines.join("\n"), refs };
}

export type FitDeps = { runFit: (input: CallInput) => Promise<CallResult<FitCheck>> };

export async function fitCheckIntake(sql: postgres.Sql, intakeId: string, deps: FitDeps): Promise<{ status: "done" | "skip"; verdict?: string; flagged?: number }> {
  const [i] = await sql<{ id: string; tenant_id: string; status: string; spec: unknown; config: { capabilities?: Capabilities; approved_claims?: { id: string; text: string; status?: string }[] } }[]>`
    select i.id, i.tenant_id, i.status, s.spec, t.config from intakes i join tenants t on t.id = i.tenant_id left join intake_specs s on s.intake_id = i.id where i.id = ${intakeId}`;
  if (!i) throw new Error(`intake ${intakeId} not found`);
  if (!i.spec) return { status: "skip" };
  const [has] = await sql`select 1 from fit_checks where intake_id = ${intakeId}`;
  if (has) return { status: "skip" };

  const claims = (i.config.approved_claims ?? []).filter((c) => c.status === "approved");
  const ctx = capabilityContext(i.config.capabilities ?? {}, claims);
  const res = await deps.runFit({
    tenantId: i.tenant_id,
    tenantContext: `Capabilities of the manufacturer:\n${ctx.text}`,
    messages: [{ role: "user", content: `Buyer's request (extracted spec):\n${wrapUntrusted(JSON.stringify(i.spec, null, 1), "intake_spec")}\nCheck the fit.` }],
    ref: { table: "intakes", id: i.id },
  });
  if (!res.ok) throw new Error(`fit-checker: ${res.status} ${res.error}`);
  const fit = res.data;
  const flagged = fit.reasons.filter((r) => !ctx.refs.has(r.capability_ref));
  const result = {
    ...fit,
    engineer_brief: fit.verdict === "no_fit" ? "" : fit.engineer_brief,
    unknown_refs: flagged.map((r) => r.capability_ref),
  };
  await sql.begin(async (tx) => {
    await tx`insert into fit_checks (tenant_id, intake_id, verdict, result, ai_call_id) values (${i.tenant_id}, ${i.id}, ${fit.verdict}, ${tx.json(result as never)}, ${res.aiCallId})`;
    await tx`update intakes set status = 'checked' where id = ${i.id} and status in ('received','extracted')`;
  });
  return { status: "done", verdict: fit.verdict, flagged: flagged.length };
}

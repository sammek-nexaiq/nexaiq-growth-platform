import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/app/_lib/session";
import { Badge, Button, Card, PageTitle, fmtDateTime } from "@/app/_components/ui";
import { can } from "@/lib/auth/roles";
import { sql, withUser } from "@/lib/db";
import type { FitCheck } from "@/lib/ai/prompts/fit-checker";
import type { IntakeSpec } from "@/lib/ai/prompts/intake-extractor";
import { VERDICT_TONE } from "../verdict";
import { decideFit } from "./actions";

type Intake = { id: string; tenant_id: string; door: string; company: string; contact_name: string; email: string; country: string | null; form: Record<string, unknown>; status: string; created_at: Date; firm_id: string | null; firm_name: string | null; source: string | null };
type File = { id: string; filename: string; bytes: number; sent_to_model: boolean; complete: boolean };
type Fit = { verdict: string; result: FitCheck & { unknown_refs?: string[] }; confirmed_verdict: string | null; override_reason: string | null; confirmed_at: Date | null; reply_draft_id: string | null; reply_guard: { rule: string; detail: string }[] | null };

const LABELS: Record<string, string> = { product: "Product", quantity: "Quantity", branding: "Branding", packaging: "Packaging", sterile: "Sterile", sterilisation_method: "Sterilisation", target_date: "Target date", target_price: "Target price", material: "Material", quantity_per_year: "Per year", quantity_first_order: "First order", device_class: "Class", timeline: "Timeline", heard: "Heard via", notes: "Notes" };

/** One intake (client): form, files, extracted spec, fit verdict, engineer brief, draft reply; confirm or override. */
export default async function IntakeDetail({ params }: PageProps<"/app/intake/[id]">) {
  const { id } = await params;
  const user = await requireUser();
  const d = await withUser(sql(), user.id, async (tx) => {
    const [intake] = await tx<Intake[]>`
      select i.id, i.tenant_id, i.door, i.company, i.contact_name, i.email, i.country, i.form, i.status, i.created_at, i.firm_id, f.name as firm_name, i.source
      from intakes i left join firms f on f.id = i.firm_id where i.id = ${id}`;
    if (!intake) return null;
    const files = await tx<File[]>`select id, filename, bytes, sent_to_model, complete from intake_files where intake_id = ${id} order by filename`;
    const [spec] = await tx<{ spec: IntakeSpec }[]>`select spec from intake_specs where intake_id = ${id}`;
    const [fit] = await tx<Fit[]>`select verdict, result, confirmed_verdict, override_reason, confirmed_at, reply_draft_id, reply_guard from fit_checks where intake_id = ${id}`;
    return { intake, files, spec: spec?.spec ?? null, fit: fit ?? null };
  });
  if (!d) notFound();
  const { intake, files, spec, fit } = d;
  const canDecide = can(user.memberships, intake.tenant_id, "client_approver");

  return (
    <div className="space-y-6">
      <PageTitle sub={<>{intake.contact_name} · {intake.email} · {intake.country} · {fmtDateTime(intake.created_at)} · {intake.door === "design" ? "own design" : "our range"}{intake.firm_id && <> · from outreach to <Link className="underline" href={`/app/firms/${intake.firm_id}`}>{intake.firm_name}</Link></>}</>}>
        {intake.company} <Badge>{intake.status}</Badge>
      </PageTitle>

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <h2 className="mb-2 text-sm font-semibold">Form</h2>
          <dl className="grid grid-cols-3 gap-x-3 gap-y-1 text-sm">
            {Object.entries(intake.form).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => (
              <div key={k} className="contents"><dt className="text-zinc-500">{LABELS[k] ?? k}</dt><dd className="col-span-2 whitespace-pre-wrap">{String(v)}</dd></div>
            ))}
          </dl>
          <h3 className="mt-4 mb-1 text-sm font-semibold">Files</h3>
          {files.length === 0 ? <p className="text-sm text-zinc-500">None.</p> : (
            <ul className="text-sm">
              {files.map((f) => (
                <li key={f.id}>
                  <a className="underline" href={`/app/intake/${id}/files/${f.id}`}>{f.filename}</a> <span className="text-zinc-500">· {(f.bytes / 1024 / 1024).toFixed(1)} MB{f.sent_to_model ? " · read by the extractor" : " · not read by the model"}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <h2 className="mb-2 text-sm font-semibold">Extracted specification</h2>
          {!spec ? <p className="text-sm text-zinc-500">Not extracted yet.</p> : (
            <div className="space-y-3 text-sm">
              {spec.items.map((it, n) => (
                <div key={n} className="rounded border border-zinc-100 p-2">
                  <div className="font-medium">{it.description}</div>
                  <div className="text-zinc-600">
                    {[it.material && `material ${it.material}`, it.dimensions, it.quantity_first_order && `first order ${it.quantity_first_order}`, it.quantity_per_year && `${it.quantity_per_year}/year`, it.sterile && `sterile: ${it.sterile}`, it.sterilisation_method, it.packaging, it.device_class].filter(Boolean).join(" · ")}
                  </div>
                  <div className="text-xs text-zinc-400">source: {it.source}</div>
                </div>
              ))}
              {spec.missing.length > 0 && <div className="text-amber-800">Missing: {spec.missing.join("; ")}</div>}
              {spec.file_summaries.map((f) => <div key={f.file} className="text-xs text-zinc-600">{f.file}: {f.summary}</div>)}
            </div>
          )}
        </Card>
      </div>

      <Card>
        <h2 className="mb-2 text-sm font-semibold">Fit check</h2>
        {!fit ? <p className="text-sm text-zinc-500">Not checked yet.</p> : (
          <div className="space-y-4 text-sm">
            <div>
              Verdict: <Badge tone={VERDICT_TONE[fit.verdict]}>{fit.verdict.replace("_", " ")}</Badge>
              {fit.confirmed_verdict && (
                <span> → confirmed <Badge tone={VERDICT_TONE[fit.confirmed_verdict]}>{fit.confirmed_verdict.replace("_", " ")}</Badge> {fit.override_reason && <span className="text-zinc-600">({fit.override_reason})</span>}</span>
              )}
            </div>
            <ul className="list-disc pl-5">
              {fit.result.reasons.map((r, n) => <li key={n}>{r.point} <span className="text-xs text-zinc-500">[{r.capability_ref}]</span></li>)}
            </ul>
            {!!fit.result.unknown_refs?.length && <p className="text-xs text-red-700">Reasons citing unknown capabilities: {fit.result.unknown_refs.join(", ")}</p>}
            {fit.result.missing.length > 0 && <p className="text-amber-800">Missing: {fit.result.missing.join("; ")}</p>}
            {fit.result.risks.length > 0 && <p className="text-zinc-700">Risks: {fit.result.risks.join("; ")}</p>}
            {fit.result.engineer_brief && (
              <div><h3 className="font-semibold">Engineer brief</h3><p className="whitespace-pre-wrap text-zinc-700">{fit.result.engineer_brief}</p></div>
            )}
            <div>
              <h3 className="font-semibold">Draft reply to the buyer</h3>
              <p className="whitespace-pre-wrap rounded bg-zinc-50 p-3 text-zinc-700">{fit.result.draft_reply}</p>
              {fit.reply_draft_id && <p className="mt-1 text-xs text-sky-800">In Gmail as a draft. A person sends it.</p>}
              {!!fit.reply_guard?.length && <p className="mt-1 text-xs text-red-700">Blocked by the guard: {fit.reply_guard.map((g) => `${g.rule} (${g.detail})`).join("; ")}</p>}
            </div>

            {canDecide && !fit.confirmed_verdict && (
              <div className="flex flex-wrap items-end gap-6 border-t border-zinc-100 pt-4">
                <form action={decideFit}>
                  <input type="hidden" name="intake_id" value={id} />
                  <input type="hidden" name="action" value="confirm" />
                  <Button>Confirm {fit.verdict.replace("_", " ")}</Button>
                </form>
                <form action={decideFit} className="flex flex-wrap items-end gap-2">
                  <input type="hidden" name="intake_id" value={id} />
                  <input type="hidden" name="action" value="override" />
                  <select name="verdict" className="rounded-md border border-zinc-300 px-2 py-1.5" defaultValue={fit.verdict === "fit" ? "partial" : "fit"}>
                    <option value="fit">fit</option><option value="partial">partial</option><option value="no_fit">no fit</option>
                  </select>
                  <input name="reason" required minLength={3} placeholder="Reason (becomes a lesson)" className="w-64 rounded-md border border-zinc-300 px-2 py-1.5" />
                  <Button tone="light">Override</Button>
                </form>
              </div>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}

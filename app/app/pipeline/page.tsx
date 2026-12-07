import Link from "next/link";
import { activeTenant } from "@/app/_lib/tenant";
import { requireUser } from "@/app/_lib/session";
import { Card, Empty, PageTitle, fmtDate } from "@/app/_components/ui";
import { can } from "@/lib/auth/roles";
import { sql, withUser } from "@/lib/db";
import { LOST_REASONS, MANUAL_STAGES, STAGES, STAGE_LABEL, type Stage } from "@/lib/pipeline/stages";
import { moveFirm } from "./actions";

type Row = { firm_id: string; name: string; stage: Stage; occurred_at: Date; value_usd: string | null; lost_reason: string | null };

const COUNT_ONLY: Stage[] = ["candidate", "researched"];

/** Kanban by stage (client). Latest event per firm, read under RLS. */
export default async function PipelinePage({ searchParams }: PageProps<"/app/pipeline">) {
  const { error } = await searchParams;
  const user = await requireUser();
  const tenant = await activeTenant(user);
  if (!tenant) return <Empty>No tenant.</Empty>;
  const cards = await withUser(sql(), user.id, (tx) => tx<Row[]>`
    select distinct on (e.firm_id) e.firm_id, f.name, e.stage, e.occurred_at, e.value_usd::text, e.lost_reason
    from pipeline_events e join firms f on f.id = e.firm_id
    where e.tenant_id = ${tenant.id} and f.merged_into is null
    order by e.firm_id, e.occurred_at desc, e.id desc`);
  const by = (s: Stage) => cards.filter((c) => c.stage === s).sort((a, b) => +b.occurred_at - +a.occurred_at);
  const canMove = can(user.memberships, tenant.id, "client_approver");

  return (
    <div>
      <PageTitle sub="Stages up to Fit confirmed are set by the system. Quote, sample, validation, order and lost are yours; values are what you enter.">Pipeline</PageTitle>
      {typeof error === "string" && (
        <p role="alert" className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Not moved: {error}.
        </p>
      )}
      <div className="mb-4 flex gap-4 text-sm text-zinc-600">
        {COUNT_ONLY.map((s) => <span key={s}>{STAGE_LABEL[s]}: <b>{by(s).length}</b></span>)}
      </div>
      <div className="flex gap-3 overflow-x-auto pb-4" data-testid="kanban">
        {STAGES.filter((s) => !COUNT_ONLY.includes(s)).map((s) => (
          <div key={s} className="w-56 shrink-0">
            <h2 className="mb-2 text-xs font-semibold uppercase text-zinc-500">{STAGE_LABEL[s]} · {by(s).length}</h2>
            <div className="space-y-2">
              {by(s).slice(0, 40).map((c) => (
                <Card key={c.firm_id} className="p-3 text-sm">
                  <Link className="font-medium hover:underline" href={`/app/firms/${c.firm_id}`}>{c.name}</Link>
                  <div className="text-xs text-zinc-500">
                    {fmtDate(c.occurred_at)}
                    {c.value_usd && ` · USD ${Number(c.value_usd).toLocaleString("en-US")}`}
                    {c.lost_reason && ` · ${c.lost_reason.replace("_", " ")}`}
                  </div>
                  {canMove && s !== "lost" && s !== "ordered" && (
                    <details className="mt-2 text-xs">
                      <summary className="cursor-pointer text-zinc-600">Move</summary>
                      <form action={moveFirm} className="mt-2 space-y-1">
                        <input type="hidden" name="firm_id" value={c.firm_id} />
                        <select name="stage" className="w-full rounded border border-zinc-300 px-1 py-1">
                          {MANUAL_STAGES.map((m) => <option key={m} value={m}>{STAGE_LABEL[m]}</option>)}
                        </select>
                        <input name="value_usd" inputMode="decimal" placeholder="Value USD (quote/order)" className="w-full rounded border border-zinc-300 px-1 py-1" />
                        <select name="lost_reason" className="w-full rounded border border-zinc-300 px-1 py-1" defaultValue="">
                          <option value="">Lost reason (if lost)</option>
                          {LOST_REASONS.map((r) => <option key={r} value={r}>{r.replace("_", " ")}</option>)}
                        </select>
                        <button className="w-full rounded bg-zinc-900 py-1 text-white">Save</button>
                      </form>
                    </details>
                  )}
                </Card>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

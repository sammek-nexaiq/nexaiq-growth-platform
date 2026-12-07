import Link from "next/link";
import { activeTenant } from "@/app/_lib/tenant";
import { requireUser } from "@/app/_lib/session";
import { Badge, Card, Empty, PageTitle, fmtDateTime } from "@/app/_components/ui";
import { isOperator } from "@/lib/auth/roles";
import { sql, withUser } from "@/lib/db";

type Row = { firm_id: string; name: string; country: string | null; score: string; tier: string; reasons: string; stage: string | null };
const PAGE = 50;

/** Ranked firms from the newest scoring run (BUILD_PACK §8), read under RLS. */
export default async function FirmsPage({ searchParams }: PageProps<"/app/firms">) {
  const user = await requireUser();
  const tenant = await activeTenant(user);
  if (!tenant) return <Empty>No tenant visible to this account.</Empty>;

  const sp = await searchParams;
  const tier = typeof sp.tier === "string" && ["A", "B", "C"].includes(sp.tier) ? sp.tier : null;
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 80) : "";
  const stage = typeof sp.stage === "string" ? sp.stage : null;
  const code = typeof sp.code === "string" && /^[A-Z]{3}$/.test(sp.code) ? sp.code : null; // FDA product code (radar segment)
  const page = Math.max(0, Number(sp.page ?? 0) || 0);

  const data = await withUser(sql(), user.id, async (tx) => {
    const [run] = await tx<{ id: string; ran_at: Date; stats: { candidates?: number; excluded?: Record<string, number>; tiers?: Record<string, number> } }[]>`
      select id, ran_at, stats from scoring_runs where tenant_id = ${tenant.id} order by id desc limit 1`;
    if (!run) return null;
    const rows = await tx<Row[]>`
      select s.firm_id, f.name, f.country, s.score::text, s.tier, s.reasons, st.stage
      from firm_scores s join firms f on f.id = s.firm_id
      left join lateral (select stage from pipeline_events p where p.firm_id = s.firm_id order by occurred_at desc, id desc limit 1) st on true
      where s.run_id = ${run.id}
        and (${tier}::text is null or s.tier = ${tier})
        and (${q} = '' or f.name ilike ${"%" + q + "%"})
        and (${stage}::text is null or st.stage = ${stage})
        and (${code}::text is null or exists (select 1 from firm_product_codes c where c.firm_id = s.firm_id and c.product_code = ${code}))
      order by s.score desc, f.name
      limit ${PAGE + 1} offset ${page * PAGE}`;
    const [{ n }] = await tx<{ n: number }[]>`select count(*)::int n from firm_merge_review where tenant_id = ${tenant.id} and decision is null`;
    return { run, rows, pendingMerges: n };
  });

  if (!data) return <><PageTitle>Firms</PageTitle><Empty>No scoring run yet. The discovery job (FDA ingest → resolve → score) fills this list.</Empty></>;
  const { run, rows, pendingMerges } = data;
  const more = rows.length > PAGE;
  const link = (p: Record<string, string | number | null>) => {
    const u = new URLSearchParams();
    const merged = { tier, q, stage, code, page: 0, ...p };
    for (const [k, v] of Object.entries(merged)) if (v !== null && v !== "" && !(k === "page" && v === 0)) u.set(k, String(v));
    return `/app/firms${u.size ? `?${u}` : ""}`;
  };

  return (
    <div>
      <PageTitle sub={<>Run of {fmtDateTime(run.ran_at)} · {run.stats.candidates ?? "?"} candidates after exclusions · tiers A {run.stats.tiers?.A ?? 0} / B {run.stats.tiers?.B ?? 0} / C {run.stats.tiers?.C ?? 0}</>}>
        Firms
      </PageTitle>
      {code && (
        <p className="mb-3 text-sm text-zinc-700">
          Firms listing FDA product code <b>{code}</b> · <Link className="underline" href={link({ code: null })}>clear</Link>
        </p>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        {[null, "A", "B", "C"].map((t) => (
          <Link key={t ?? "all"} href={link({ tier: t })} className={`rounded-md border px-2 py-1 ${tier === t ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-300 bg-white"}`}>
            {t ? `Tier ${t}` : "All tiers"}
          </Link>
        ))}
        <form className="ml-auto flex gap-2" action="/app/firms">
          {tier && <input type="hidden" name="tier" value={tier} />}
          <input name="q" defaultValue={q} placeholder="Search firm name" className="rounded-md border border-zinc-300 px-2 py-1" />
          <button className="rounded-md border border-zinc-300 bg-white px-2 py-1">Search</button>
        </form>
        {isOperator(user.memberships) && (
          <Link href="/app/firms/merges" className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-amber-900">
            Merge review ({pendingMerges})
          </Link>
        )}
      </div>
      {rows.length === 0 ? (
        <Empty>No firms match these filters.</Empty>
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full text-sm" data-testid="firms">
            <thead className="bg-zinc-50 text-left text-zinc-600">
              <tr><th className="px-3 py-2">#</th><th className="px-3 py-2">Firm</th><th className="px-3 py-2">Score</th><th className="px-3 py-2">Tier</th><th className="px-3 py-2">Why</th><th className="px-3 py-2">Stage</th></tr>
            </thead>
            <tbody>
              {rows.slice(0, PAGE).map((r, i) => (
                <tr key={r.firm_id} className="border-t border-zinc-100 align-top">
                  <td className="px-3 py-2 text-zinc-500">{page * PAGE + i + 1}</td>
                  <td className="px-3 py-2"><Link href={`/app/firms/${r.firm_id}`} className="font-medium hover:underline">{r.name}</Link><div className="text-xs text-zinc-500">{r.country ?? ""}</div></td>
                  <td className="px-3 py-2 tabular-nums">{Number(r.score).toFixed(1)}</td>
                  <td className="px-3 py-2"><Badge tone={r.tier === "A" ? "green" : r.tier === "B" ? "blue" : "zinc"}>{r.tier}</Badge></td>
                  <td className="px-3 py-2 text-zinc-700">{r.reasons}</td>
                  <td className="px-3 py-2 text-zinc-600">{r.stage ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <div className="mt-4 flex justify-between text-sm">
        {page > 0 ? <Link href={link({ page: page - 1 })} className="hover:underline">← Previous</Link> : <span />}
        {more && <Link href={link({ page: page + 1 })} className="hover:underline">Next →</Link>}
      </div>
    </div>
  );
}

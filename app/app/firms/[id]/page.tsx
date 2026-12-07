import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { activeTenant } from "@/app/_lib/tenant";
import { requireUser } from "@/app/_lib/session";
import { Badge, Card, PageTitle, fmtDate, fmtDateTime } from "@/app/_components/ui";
import { isOperator } from "@/lib/auth/roles";
import { sql, withUser } from "@/lib/db";
import { setFirmDomain } from "./actions";

/** One firm: score, reasons, claims with links, contacts, timeline (BUILD_PACK §8). */
export default async function FirmPage({ params }: PageProps<"/app/firms/[id]">) {
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) notFound();
  const user = await requireUser();
  const tenant = await activeTenant(user);
  if (!tenant) notFound();

  const d = await withUser(sql(), user.id, async (tx) => {
    const [firm] = await tx<{ id: string; name: string; country: string | null; state: string | null; city: string | null; domain: string | null; owner_operator_number: string | null; establishment_types: string[]; active: boolean; merged_into: string | null; first_seen: Date }[]>`
      select id, name, country, state, city, domain, owner_operator_number, establishment_types, active, merged_into, first_seen from firms where id = ${id}`;
    if (!firm) return null;
    const [score] = await tx<{ score: string; tier: string; reasons: string; signals: Record<string, number>; ran_at: Date }[]>`
      select s.score::text, s.tier, s.reasons, s.signals, r.ran_at from firm_scores s join scoring_runs r on r.id = s.run_id
      where s.firm_id = ${id} order by s.run_id desc limit 1`;
    const codes = await tx<{ product_code: string; first_listed: Date | null; device_name: string | null; ours: boolean }[]>`
      select p.product_code, p.first_listed, c.device_name, exists (select 1 from capability_codes k where k.tenant_id = p.tenant_id and k.product_code = p.product_code) ours
      from firm_product_codes p left join fda_product_codes c on c.product_code = p.product_code
      where p.firm_id = ${id} order by ours desc, p.first_listed desc nulls last limit 60`;
    const [{ n_codes }] = await tx<{ n_codes: number }[]>`select count(*)::int n_codes from firm_product_codes where firm_id = ${id}`;
    const brands = await tx<{ brand: string }[]>`select brand from firm_brands where firm_id = ${id} order by brand limit 30`;
    const claims = await tx<{ id: string; claim: string; category: string; url: string; quote: string; quote_verified: boolean }[]>`
      select id::text, claim, category, url, quote, quote_verified from research_claims where firm_id = ${id} and quote_verified order by created_at desc limit 20`;
    const contacts = await tx<{ id: string; full_name: string | null; title: string | null; email: string | null; email_status: string; source: string; source_url: string | null }[]>`
      select id, full_name, title, email, email_status, source, source_url from contacts where firm_id = ${id} order by email_status = 'verified' desc, created_at`;
    const timeline = await tx<{ at: Date; what: string; note: string | null }[]>`
      select occurred_at at, 'Stage: ' || stage what, coalesce(note, lost_reason) note from pipeline_events where firm_id = ${id}
      union all select decided_at, 'Review: ' || decision, reason from review_decisions where firm_id = ${id}
      order by 1 desc limit 30`;
    return { firm, score, codes, n_codes, brands, claims, contacts, timeline };
  });
  if (!d) notFound();
  const { firm, score } = d;

  return (
    <div className="space-y-6">
      <Link href="/app/firms" className="text-sm text-zinc-600 hover:underline">← Firms</Link>
      <PageTitle sub={<>{[firm.city, firm.state, firm.country].filter(Boolean).join(", ")} · owner/operator {firm.owner_operator_number ?? "—"} · first seen {fmtDate(firm.first_seen)}</>}>
        {firm.name} {firm.merged_into && <Badge tone="amber">merged</Badge>} {!firm.active && <Badge tone="red">inactive</Badge>}
      </PageTitle>

      <Card>
        {score ? (
          <>
            <div className="flex items-baseline gap-3">
              <span className="text-2xl font-semibold tabular-nums">{Number(score.score).toFixed(1)}</span>
              <Badge tone={score.tier === "A" ? "green" : score.tier === "B" ? "blue" : "zinc"}>Tier {score.tier}</Badge>
              <span className="text-xs text-zinc-500">run {fmtDateTime(score.ran_at)}</span>
            </div>
            <p className="mt-2 text-sm">{score.reasons}</p>
            <dl className="mt-3 grid grid-cols-5 gap-2 text-xs">
              {Object.entries(score.signals).map(([k, v]) => (
                <div key={k}><dt className="text-zinc-500">{k}</dt><dd className="tabular-nums">{Number(v).toFixed(2)}</dd></div>
              ))}
            </dl>
          </>
        ) : (
          <p className="text-sm text-zinc-600">Not scored (excluded or not in the latest run).</p>
        )}
        <p className="mt-3 text-xs text-zinc-500">Establishment: {firm.establishment_types.join(", ") || "—"}{firm.domain && <> · <a className="underline" href={`https://${firm.domain}`} rel="noreferrer noopener" target="_blank">{firm.domain}</a></>}</p>
        {isOperator(user.memberships) && (
          <form action={setFirmDomain} className="mt-3 flex gap-2 text-sm">
            <input type="hidden" name="firm_id" value={firm.id} />
            <input name="domain" defaultValue={firm.domain ?? ""} placeholder="company website, e.g. acme.com" className="w-64 rounded-md border border-zinc-300 px-2 py-1" />
            <button className="rounded-md border border-zinc-300 bg-white px-2 py-1 hover:bg-zinc-100">Save and research</button>
          </form>
        )}
      </Card>

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <h2 className="font-medium">Research claims</h2>
          {d.claims.length === 0 ? <p className="mt-2 text-sm text-zinc-500">None yet (Tier A firms are researched).</p> : (
            <ul className="mt-2 space-y-3 text-sm">
              {d.claims.map((c) => (
                <li key={c.id}>
                  <div>{c.claim} <Badge>{c.category.replace(/_/g, " ")}</Badge></div>
                  <blockquote className="mt-1 border-l-2 border-zinc-200 pl-2 text-xs text-zinc-600">“{c.quote}”</blockquote>
                  <a href={c.url} className="text-xs text-sky-700 underline" rel="noreferrer noopener" target="_blank">{c.url}</a>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <h2 className="font-medium">Contacts</h2>
          {d.contacts.length === 0 ? <p className="mt-2 text-sm text-zinc-500">None yet.</p> : (
            <ul className="mt-2 space-y-2 text-sm">
              {d.contacts.map((c) => (
                <li key={c.id}>
                  <span className="font-medium">{c.full_name ?? "—"}</span> · {c.title ?? "—"}
                  <div className="text-xs text-zinc-600">{c.email ?? "no email"} <Badge tone={c.email_status === "verified" ? "green" : c.email_status === "invalid" ? "red" : "amber"}>{c.email_status}</Badge> <span className="text-zinc-400">{c.source}</span></div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <h2 className="font-medium">Product codes ({d.n_codes})</h2>
          <ul className="mt-2 space-y-1 text-sm">
            {d.codes.map((c) => (
              <li key={c.product_code} className={c.ours ? "" : "text-zinc-500"}>
                <span className="font-mono">{c.product_code}</span> {c.device_name ?? ""} {c.ours && <Badge tone="green">{tenant.name.split(" ")[0]} makes</Badge>} <span className="text-xs text-zinc-400">{fmtDate(c.first_listed)}</span>
              </li>
            ))}
          </ul>
        </Card>
        <Card>
          <h2 className="font-medium">Brands (UDI)</h2>
          <p className="mt-2 text-sm text-zinc-700">{d.brands.map((b) => b.brand).join(" · ") || "—"}</p>
          <h2 className="mt-5 font-medium">Timeline</h2>
          {d.timeline.length === 0 ? <p className="mt-2 text-sm text-zinc-500">—</p> : (
            <ul className="mt-2 space-y-1 text-sm">
              {d.timeline.map((t, i) => <li key={i}><span className="text-xs text-zinc-500">{fmtDateTime(t.at)}</span> {t.what}{t.note ? ` — ${t.note}` : ""}</li>)}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

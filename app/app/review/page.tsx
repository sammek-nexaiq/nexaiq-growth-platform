import Link from "next/link";
import { redirect } from "next/navigation";
import { activeTenant } from "@/app/_lib/tenant";
import { requireUser } from "@/app/_lib/session";
import { Badge, Button, Card, Empty, PageTitle } from "@/app/_components/ui";
import { isOperator } from "@/lib/auth/roles";
import { sql, withUser } from "@/lib/db";
import { checkClaim, reviewFirm } from "./actions";

type FirmRow = { firm_id: string; name: string; country: string | null; domain: string | null; score: string; reasons: string };
type Claim = { id: string; firm_id: string; claim: string; category: string; url: string; quote: string };
type Contact = { firm_id: string; full_name: string | null; title: string | null; email: string | null; email_status: string };

/** Weekly Tier A review (operator): Good / Wrong fit (reason) / Bad data, plus 10 claim spot-checks. */
export default async function ReviewPage() {
  const user = await requireUser();
  if (!isOperator(user.memberships)) redirect("/app");
  const tenant = await activeTenant(user);
  if (!tenant) return <Empty>No tenant.</Empty>;

  const d = await withUser(sql(), user.id, async (tx) => {
    const firms = await tx<FirmRow[]>`
      select s.firm_id, f.name, f.country, f.domain, s.score::text, s.reasons
      from firm_scores s join firms f on f.id = s.firm_id
      where s.run_id = (select max(id) from scoring_runs where tenant_id = ${tenant.id}) and s.tier = 'A'
        and not exists (select 1 from review_decisions r where r.firm_id = s.firm_id)
      order by s.score desc limit 25`;
    const ids = firms.map((f) => f.firm_id);
    const claims = await tx<Claim[]>`select id::text, firm_id, claim, category, url, quote from research_claims where firm_id = any(${ids}::uuid[]) and quote_verified order by id`;
    const contacts = await tx<Contact[]>`select firm_id, full_name, title, email, email_status from contacts where firm_id = any(${ids}::uuid[]) order by email_status = 'verified' desc`;
    // Stable weekly sample: 10 unchecked verified claims, ordered by a hash of id + ISO week.
    const spot = await tx<(Claim & { firm_name: string })[]>`
      select c.id::text, c.firm_id, c.claim, c.category, c.url, c.quote, f.name firm_name
      from research_claims c join firms f on f.id = c.firm_id
      where c.tenant_id = ${tenant.id} and c.quote_verified and c.check_result is null
      order by md5(c.id::text || to_char(now(), 'IYYY-IW')) limit 10`;
    const [{ reviewed }] = await tx<{ reviewed: number }[]>`select count(*)::int reviewed from review_decisions where tenant_id = ${tenant.id}`;
    return { firms, claims, contacts, spot, reviewed };
  });

  return (
    <div className="space-y-8">
      <PageTitle sub={`Tier A firms not yet reviewed (${d.firms.length} shown, ${d.reviewed} decided so far). Only Good firms can be contacted.`}>Review</PageTitle>
      {d.firms.length === 0 ? <Empty>Nothing to review. Tier A appears after a scoring run; claims and contacts after research.</Empty> : (
        <div className="space-y-4" data-testid="review-list">
          {d.firms.map((f) => {
            const claims = d.claims.filter((c) => c.firm_id === f.firm_id);
            const contacts = d.contacts.filter((c) => c.firm_id === f.firm_id);
            return (
              <Card key={f.firm_id}>
                <div className="flex items-baseline justify-between gap-4">
                  <div>
                    <Link href={`/app/firms/${f.firm_id}`} className="font-medium hover:underline">{f.name}</Link>
                    <span className="ml-2 text-sm text-zinc-500">{f.country} {f.domain && `· ${f.domain}`}</span>
                  </div>
                  <span className="tabular-nums text-sm">{Number(f.score).toFixed(1)}</span>
                </div>
                <p className="mt-1 text-sm text-zinc-700">{f.reasons}</p>
                <div className="mt-3 grid gap-4 md:grid-cols-2">
                  <div>
                    <h3 className="text-xs font-medium uppercase text-zinc-500">Claims</h3>
                    {claims.length === 0 ? <p className="text-sm text-zinc-500">No verified claims.</p> : claims.map((c) => (
                      <p key={c.id} className="mt-1 text-sm">{c.claim} <a href={c.url} target="_blank" rel="noreferrer noopener" className="text-xs text-sky-700 underline">source</a></p>
                    ))}
                  </div>
                  <div>
                    <h3 className="text-xs font-medium uppercase text-zinc-500">Contacts</h3>
                    {contacts.length === 0 ? <p className="text-sm text-zinc-500">None.</p> : contacts.map((c, i) => (
                      <p key={i} className="mt-1 text-sm">{c.full_name} · {c.title} <span className="text-xs text-zinc-600">{c.email}</span> <Badge tone={c.email_status === "verified" ? "green" : "amber"}>{c.email_status}</Badge></p>
                    ))}
                  </div>
                </div>
                <form action={reviewFirm} className="mt-4 flex flex-wrap items-center gap-2">
                  <input type="hidden" name="firm_id" value={f.firm_id} />
                  <Button name="decision" value="good">Good</Button>
                  <input name="reason" placeholder="Reason (needed for wrong fit)" className="w-64 rounded-md border border-zinc-300 px-2 py-1 text-sm" />
                  <Button name="decision" value="wrong_fit" tone="light">Wrong fit</Button>
                  <Button name="decision" value="bad_data" tone="red">Bad data</Button>
                </form>
              </Card>
            );
          })}
        </div>
      )}

      <section>
        <h2 className="font-medium">Spot-check this week ({d.spot.length})</h2>
        <p className="text-sm text-zinc-600">Open the source and check the quote supports the claim.</p>
        {d.spot.length === 0 ? <Empty>No unchecked claims.</Empty> : (
          <div className="mt-3 space-y-2">
            {d.spot.map((c) => (
              <Card key={c.id} className="flex items-start justify-between gap-4">
                <div className="text-sm">
                  <div><span className="font-medium">{c.firm_name}</span>: {c.claim}</div>
                  <blockquote className="mt-1 border-l-2 border-zinc-200 pl-2 text-xs text-zinc-600">“{c.quote}”</blockquote>
                  <a href={c.url} target="_blank" rel="noreferrer noopener" className="text-xs text-sky-700 underline">{c.url}</a>
                </div>
                <form action={checkClaim} className="flex shrink-0 gap-2">
                  <input type="hidden" name="claim_id" value={c.id} />
                  <Button name="result" value="correct" tone="light">Correct</Button>
                  <Button name="result" value="wrong" tone="red">Wrong</Button>
                </form>
              </Card>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

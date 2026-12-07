import Link from "next/link";
import { redirect } from "next/navigation";
import { activeTenant } from "@/app/_lib/tenant";
import { requireUser } from "@/app/_lib/session";
import { Button, Card, Empty, PageTitle } from "@/app/_components/ui";
import { isOperator } from "@/lib/auth/roles";
import { sql, withUser } from "@/lib/db";
import { decideMerge } from "./actions";

type Pair = { id: string; similarity: string; a_id: string; a_name: string; a_city: string | null; b_id: string; b_name: string; b_city: string | null; country: string | null };

/** Near-duplicate firm names (trigram 0.6–0.85, same country) for an operator to decide. */
export default async function MergesPage() {
  const user = await requireUser();
  if (!isOperator(user.memberships)) redirect("/app/firms");
  const tenant = await activeTenant(user);
  if (!tenant) return <Empty>No tenant.</Empty>;
  const pairs = await withUser(sql(), user.id, (tx) => tx<Pair[]>`
    select m.id::text, m.similarity::text, a.id a_id, a.name a_name, a.city a_city, b.id b_id, b.name b_name, b.city b_city, a.country
    from firm_merge_review m join firms a on a.id = m.firm_a join firms b on b.id = m.firm_b
    where m.tenant_id = ${tenant.id} and m.decision is null
    order by m.similarity desc limit 100`);
  return (
    <div>
      <Link href="/app/firms" className="text-sm text-zinc-600 hover:underline">← Firms</Link>
      <PageTitle sub="Pairs with similar names in the same country. Merging moves codes, brands and identifiers to the firm with more listings.">Merge review</PageTitle>
      {pairs.length === 0 ? <Empty>Nothing to review.</Empty> : (
        <div className="space-y-3" data-testid="merge-review">
          {pairs.map((p) => (
            <Card key={p.id} className="flex items-center justify-between gap-4">
              <div className="text-sm">
                <Link className="font-medium hover:underline" href={`/app/firms/${p.a_id}`}>{p.a_name}</Link> <span className="text-zinc-500">{p.a_city}</span>
                <span className="mx-2 text-zinc-400">vs</span>
                <Link className="font-medium hover:underline" href={`/app/firms/${p.b_id}`}>{p.b_name}</Link> <span className="text-zinc-500">{p.b_city}</span>
                <div className="text-xs text-zinc-500">{p.country} · similarity {Number(p.similarity).toFixed(2)}</div>
              </div>
              <form action={decideMerge} className="flex shrink-0 gap-2">
                <input type="hidden" name="id" value={p.id} />
                <Button name="decision" value="merge">Merge</Button>
                <Button name="decision" value="keep_separate" tone="light">Keep separate</Button>
              </form>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

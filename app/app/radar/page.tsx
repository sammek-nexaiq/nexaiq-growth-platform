import Link from "next/link";
import { activeTenant } from "@/app/_lib/tenant";
import { requireUser } from "@/app/_lib/session";
import { Badge, Button, Card, Empty, PageTitle, fmtDate } from "@/app/_components/ui";
import { can } from "@/lib/auth/roles";
import { sql, withUser } from "@/lib/db";
import type { RadarCard } from "@/lib/ai/prompts/radar-analyst";
import { decideRadar } from "./actions";

type Item = { id: string; source: string; external_id: string; title: string | null; data: Record<string, unknown>; card: RadarCard | null; card_error: string | null; decision: string | null; matching_firms: number | null; created_at: Date };

const SOURCE: Record<string, string> = { clearance_510k: "New 510(k) clearance", patent_new: "New patent", patent_term: "Patent near term end (estimate)" };
const FIT_TONE = { strong: "green", possible: "amber", weak: "zinc" } as const;

/** Opportunity cards (BUILD_PACK §4.6). A shortlist, never a clearance opinion. */
export default async function RadarPage() {
  const user = await requireUser();
  const tenant = await activeTenant(user);
  if (!tenant) return <Empty>No tenant.</Empty>;
  const enabled = !!(tenant.config.radar as { enabled?: boolean } | undefined)?.enabled;
  const items = await withUser(sql(), user.id, (tx) => tx<Item[]>`
    select id, source, external_id, title, data, card, card_error, decision, matching_firms, created_at from radar_items
    where tenant_id = ${tenant.id} order by (decision is null) desc, created_at desc limit 100`);
  const canDecide = can(user.memberships, tenant.id, "client_approver");

  return (
    <div>
      <PageTitle sub="Patents and new FDA clearances that may suit your processes. Every card needs a freedom-to-operate review before any investment.">Product radar</PageTitle>
      {!enabled && <p className="mb-4 rounded-md bg-zinc-100 p-3 text-sm text-zinc-700">Radar is switched off for this tenant (radar.enabled in Settings).</p>}
      {items.length === 0 ? (
        <Empty>No cards yet.</Empty>
      ) : (
        <div className="grid gap-4 md:grid-cols-2" data-testid="radar-cards">
          {items.map((i) => (
            <Card key={i.id}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs text-zinc-500">{SOURCE[i.source] ?? i.source} · {i.external_id} · {fmtDate(i.created_at)}</p>
                  <h2 className="font-medium">{i.card?.title ?? i.title}</h2>
                </div>
                {i.card && <Badge tone={FIT_TONE[i.card.possible_fit]}>{i.card.possible_fit} fit</Badge>}
              </div>
              {i.card ? (
                <div className="mt-2 space-y-2 text-sm">
                  <p>{i.card.what_it_is}</p>
                  <p className="text-zinc-600">Processes: {i.card.fit_processes.join(", ") || "none of ours"}</p>
                  <p className="text-zinc-600">
                    Sold by: {i.card.buyer_types.join(", ") || "—"}
                    {typeof i.data.product_code === "string" && i.matching_firms != null && (
                      <> · <Link className="underline" href={`/app/firms?code=${i.data.product_code}`}>{i.matching_firms} firms list {i.data.product_code}</Link></>
                    )}
                  </p>
                  <p className="rounded bg-amber-50 p-2 text-xs text-amber-900">{i.card.caution}</p>
                </div>
              ) : (
                <p className="mt-2 text-sm text-zinc-500">{i.card_error ? ((i.card_error.startsWith("invalid_output") || i.card_error.startsWith("checks")) ? "Card not written: the summary failed the platform's checks." : "Card not written: the model call failed.") : "Card not written yet."}</p>
              )}
              <div className="mt-3 flex items-center gap-2">
                {i.decision ? (
                  <Badge tone={i.decision === "interested" ? "green" : "zinc"}>{i.decision === "interested" ? "Interested" : "Not for us"}</Badge>
                ) : (
                  canDecide && i.card && (
                    <form action={decideRadar} className="flex gap-2">
                      <input type="hidden" name="id" value={i.id} />
                      <Button name="decision" value="interested">Interested</Button>
                      <Button name="decision" value="not_for_us" tone="light">Not for us</Button>
                    </form>
                  )
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

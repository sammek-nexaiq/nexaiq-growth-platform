import { activeTenant } from "@/app/_lib/tenant";
import { requireUser } from "@/app/_lib/session";
import { Badge, Button, Card, Empty, PageTitle, fmtDate } from "@/app/_components/ui";
import { can } from "@/lib/auth/roles";
import { sql, withUser } from "@/lib/db";
import { decideLesson } from "./actions";

type Lesson = { id: string; kind: string; text: string; status: string; evidence: { evidence_count?: number } | null; week: string | null; created_at: Date; decided_at: Date | null };

const USE: Record<string, string> = {
  tone: "Added to the email writer's instructions once accepted.",
  content: "Added to the email writer's instructions once accepted.",
  capability: "A note for whoever updates the capabilities in Settings; it does not change the fit checker by itself.",
};

/** Proposed lessons to accept or reject (BUILD_PACK §4.7). */
export default async function LessonsPage() {
  const user = await requireUser();
  const tenant = await activeTenant(user);
  if (!tenant || !can(user.memberships, tenant.id, "client_approver")) return <Empty>Lessons are for approvers and admins.</Empty>;
  const rows = await withUser(sql(), user.id, (tx) => tx<Lesson[]>`
    select id, kind, text, status, evidence, week::text, created_at, decided_at from lessons where tenant_id = ${tenant.id}
    order by (status = 'proposed') desc, created_at desc limit 100`);
  const proposed = rows.filter((r) => r.status === "proposed");
  const decided = rows.filter((r) => r.status !== "proposed");

  return (
    <div className="space-y-8">
      <PageTitle sub="Patterns in how your team edited AI drafts or overrode fit verdicts. Nothing is used until you accept it.">Lessons</PageTitle>
      <section>
        <h2 className="mb-2 text-sm font-semibold">To decide · {proposed.length}</h2>
        {proposed.length === 0 ? (
          <Empty>Nothing to decide.</Empty>
        ) : (
          <div className="space-y-3" data-testid="lessons-proposed">
            {proposed.map((l) => (
              <Card key={l.id}>
                <div className="flex items-center gap-2 text-xs text-zinc-500">
                  <Badge tone="blue">{l.kind}</Badge>
                  {l.evidence?.evidence_count ? <span>seen {l.evidence.evidence_count}×</span> : null}
                  <span>{l.week ? `week of ${l.week}` : fmtDate(l.created_at)}</span>
                </div>
                <p className="mt-2 text-sm">{l.text}</p>
                <p className="mt-1 text-xs text-zinc-500">{USE[l.kind] ?? ""}</p>
                <form action={decideLesson} className="mt-3 flex gap-2">
                  <input type="hidden" name="id" value={l.id} />
                  <Button name="status" value="accepted">Accept</Button>
                  <Button name="status" value="rejected" tone="light">Reject</Button>
                </form>
              </Card>
            ))}
          </div>
        )}
      </section>
      {decided.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold">Decided</h2>
          <ul className="space-y-1 text-sm">
            {decided.map((l) => (
              <li key={l.id} className="flex gap-2">
                <Badge tone={l.status === "accepted" ? "green" : "zinc"}>{l.status}</Badge>
                <span className="text-zinc-700">{l.text}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

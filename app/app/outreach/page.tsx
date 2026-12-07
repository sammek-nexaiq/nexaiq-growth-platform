import Link from "next/link";
import { redirect } from "next/navigation";
import { activeTenant } from "@/app/_lib/tenant";
import { requireUser } from "@/app/_lib/session";
import { Badge, Card, Empty, PageTitle, fmtDateTime } from "@/app/_components/ui";
import { can } from "@/lib/auth/roles";
import { gmailConfigured } from "@/lib/connectors/gmail-oauth";
import { sql, withUser } from "@/lib/db";

type Msg = {
  id: string; step: number; status: string; subject: string | null; note: string | null; send_after: Date | null; sent_at: Date | null;
  firm_id: string; firm_name: string; contact: string | null; email: string | null; failures: { rule: string; detail: string }[] | null;
};
type Reply = { id: string; firm_name: string | null; from_email: string; received_at: Date | null; label: string | null; summary: string | null; asks: string[] | null; needs_human_input: string[] | null; suggested_draft_id: string | null; guard_failures: { rule: string }[] | null; triage_source: string | null };
type Box = { id: string; address: string; daily_cap: number; active: boolean; connected_at: Date | null; last_error: string | null };

const TONE: Record<string, "zinc" | "green" | "amber" | "red" | "blue"> = { pending: "zinc", drafted: "zinc", blocked: "red", in_gmail: "blue", sent: "green", cancelled: "zinc" };
const LABEL_TONE: Record<string, "zinc" | "green" | "amber" | "red" | "blue"> = { interested: "green", question: "blue", later: "amber", not_interested: "red", unsubscribe: "red", bounce: "red" };

/** Outreach status (operator, approver): guarded drafts, in Gmail, sent, replies; guard failures with reasons. */
export default async function OutreachPage({ searchParams }: PageProps<"/app/outreach">) {
  const user = await requireUser();
  const tenant = await activeTenant(user);
  if (!tenant) return <Empty>No tenant.</Empty>;
  if (!can(user.memberships, tenant.id, "client_approver")) redirect("/app");
  const q = await searchParams;

  const d = await withUser(sql(), user.id, async (tx) => {
    const boxes = await tx<Box[]>`select id, address, daily_cap, active, connected_at, last_error from mailboxes where tenant_id = ${tenant.id} order by address`;
    const counts = await tx<{ status: string; n: number }[]>`select status, count(*)::int n from outreach_messages where tenant_id = ${tenant.id} and due_at < 'infinity' group by status`;
    const msgs = await tx<Msg[]>`
      select m.id, m.step, m.status, m.subject, m.note, m.send_after, m.sent_at, f.id firm_id, f.name firm_name, c.full_name contact, c.email,
             (select g.failures from guard_results g where g.message_id = m.id order by g.checked_at desc limit 1) failures
      from outreach_messages m join outreach_sequences s on s.id = m.sequence_id join firms f on f.id = s.firm_id join contacts c on c.id = s.contact_id
      where m.tenant_id = ${tenant.id} and m.status <> 'pending'
      order by coalesce(m.sent_at, m.drafted_at, m.due_at) desc limit 100`;
    const replies = await tx<Reply[]>`
      select r.id, f.name firm_name, r.from_email, r.received_at, r.label, r.summary, r.asks, r.needs_human_input, r.suggested_draft_id, r.guard_failures, r.triage_source
      from replies r left join outreach_sequences s on s.id = r.sequence_id left join firms f on f.id = s.firm_id
      where r.tenant_id = ${tenant.id} order by r.received_at desc nulls last limit 50`;
    return { boxes, counts, msgs, replies };
  });
  const count = (s: string) => d.counts.find((c) => c.status === s)?.n ?? 0;
  const canConnect = can(user.memberships, tenant.id, "client_admin");

  return (
    <div className="space-y-6">
      <PageTitle sub="Every email is a Gmail draft that a person sends. The guard (code) checks each draft first.">Outreach</PageTitle>

      {tenant.outreach_paused && <p className="rounded-md bg-red-50 p-3 text-sm text-red-800">Outreach is paused (kill switch). No drafts or follow-ups are made; replies and opt-outs are still processed.</p>}
      {q.connected && <p className="rounded-md bg-emerald-50 p-3 text-sm text-emerald-800">Mailbox connected.</p>}
      {q.error && <p className="rounded-md bg-red-50 p-3 text-sm text-red-800">Gmail connection failed: {String(q.error)}.</p>}

      <Card>
        <h2 className="mb-3 text-sm font-semibold">Mailbox</h2>
        {d.boxes.length === 0 ? (
          <p className="text-sm text-zinc-600">No outreach mailbox connected. Drafts wait until one is.</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {d.boxes.map((b) => (
              <li key={b.id}>
                {b.address} · cap {b.daily_cap}/day · {b.active ? <Badge tone="green">active</Badge> : <Badge>inactive</Badge>}
                {b.connected_at && <span className="text-zinc-500"> · connected {fmtDateTime(b.connected_at)}</span>}
                {b.last_error && <span className="text-red-700"> · {b.last_error}</span>}
              </li>
            ))}
          </ul>
        )}
        {canConnect && (
          <div className="mt-3">
            {gmailConfigured() ? (
              <a href="/app/outreach/connect" className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-100">Connect Gmail mailbox</a>
            ) : (
              <p className="text-xs text-zinc-500">Gmail connection needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and ENCRYPTION_KEY on the server.</p>
            )}
          </div>
        )}
      </Card>

      <div className="grid grid-cols-5 gap-3 text-center text-sm" data-testid="outreach-counts">
        {["drafted", "blocked", "in_gmail", "sent", "cancelled"].map((s) => (
          <Card key={s} className="p-3">
            <div className="text-xl font-semibold">{count(s)}</div>
            <div className="text-zinc-600">{s.replace("_", " ")}</div>
          </Card>
        ))}
      </div>

      <Card>
        <h2 className="mb-3 text-sm font-semibold">Drafts and sent</h2>
        {d.msgs.length === 0 ? (
          <Empty>No drafts yet. Marking a firm Good in Review starts its sequence.</Empty>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-zinc-500">
              <tr><th className="py-1">Firm</th><th>To</th><th>Step</th><th>Status</th><th>Subject / reason</th></tr>
            </thead>
            <tbody>
              {d.msgs.map((m) => (
                <tr key={m.id} className="border-t border-zinc-100 align-top">
                  <td className="py-2"><Link className="hover:underline" href={`/app/firms/${m.firm_id}`}>{m.firm_name}</Link></td>
                  <td>{m.contact ?? m.email}</td>
                  <td>{m.step}</td>
                  <td><Badge tone={TONE[m.status]}>{m.status.replace("_", " ")}</Badge></td>
                  <td>
                    <div>{m.subject}</div>
                    {m.status === "blocked" && m.failures?.map((f, i) => <div key={i} className="text-xs text-red-700">{f.rule}: {f.detail}</div>)}
                    {m.send_after && m.status === "in_gmail" && <div className="text-xs text-zinc-500">send after {fmtDateTime(m.send_after)}</div>}
                    {m.sent_at && <div className="text-xs text-zinc-500">sent {fmtDateTime(m.sent_at)}</div>}
                    {m.note && m.status !== "blocked" && <div className="text-xs text-zinc-500">{m.note}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Card>
        <h2 className="mb-3 text-sm font-semibold">Replies</h2>
        {d.replies.length === 0 ? (
          <Empty>No replies yet.</Empty>
        ) : (
          <ul className="space-y-3 text-sm">
            {d.replies.map((r) => (
              <li key={r.id} className="border-t border-zinc-100 pt-2">
                <div>
                  <span className="font-medium">{r.firm_name ?? r.from_email}</span> · {r.from_email} · {r.received_at ? fmtDateTime(r.received_at) : ""}{" "}
                  {r.label ? <Badge tone={LABEL_TONE[r.label] ?? "zinc"}>{r.label}</Badge> : <Badge>triage pending</Badge>}
                  {r.triage_source === "keyword" && <span className="text-xs text-zinc-500"> (opt-out found by code)</span>}
                </div>
                {r.summary && <div className="text-zinc-700">{r.summary}</div>}
                {!!r.asks?.length && <div className="text-xs text-zinc-600">Asks: {r.asks.join("; ")}</div>}
                {!!r.needs_human_input?.length && <div className="text-xs text-amber-800">Needs your answer: {r.needs_human_input.join("; ")}</div>}
                {r.suggested_draft_id && <div className="text-xs text-sky-800">Suggested reply is a draft in Gmail.</div>}
                {!!r.guard_failures?.length && <div className="text-xs text-red-700">Suggested reply blocked: {r.guard_failures.map((f) => f.rule).join(", ")}</div>}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

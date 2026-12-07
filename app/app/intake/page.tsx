import Link from "next/link";
import { activeTenant } from "@/app/_lib/tenant";
import { requireUser } from "@/app/_lib/session";
import { Badge, Card, Empty, PageTitle, fmtDateTime } from "@/app/_components/ui";
import { sql, withUser } from "@/lib/db";
import { VERDICT_TONE } from "./verdict";

type Row = { id: string; created_at: Date; door: string; company: string; contact_name: string; status: string; verdict: string | null; confirmed_verdict: string | null; missing: number | null; files: number };

/** Intakes (client): newest first, with extraction and fit status. */
export default async function IntakeList() {
  const user = await requireUser();
  const tenant = await activeTenant(user);
  if (!tenant) return <Empty>No tenant.</Empty>;
  const rows = await withUser(sql(), user.id, (tx) => tx<Row[]>`
    select i.id, i.created_at, i.door, i.company, i.contact_name, i.status, f.verdict, f.confirmed_verdict,
           cardinality(s.missing) as missing, (select count(*)::int from intake_files x where x.intake_id = i.id) as files
    from intakes i left join intake_specs s on s.intake_id = i.id left join fit_checks f on f.intake_id = i.id
    where i.tenant_id = ${tenant.id} and i.status <> 'uploading' order by i.created_at desc limit 200`);
  return (
    <div>
      <PageTitle sub={<>Requests from the public form <Link className="underline" href={`/rfq/${tenant.slug}`}>/rfq/{tenant.slug}</Link>.</>}>Intake</PageTitle>
      {rows.length === 0 ? (
        <Empty>No requests yet.</Empty>
      ) : (
        <Card className="p-0">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-zinc-500">
              <tr><th className="px-4 py-2">Received</th><th>Company</th><th>Door</th><th>Files</th><th>Missing</th><th>Verdict</th><th>Status</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-zinc-100">
                  <td className="px-4 py-2">{fmtDateTime(r.created_at)}</td>
                  <td><Link className="font-medium hover:underline" href={`/app/intake/${r.id}`}>{r.company}</Link> <span className="text-zinc-500">· {r.contact_name}</span></td>
                  <td>{r.door}</td>
                  <td>{r.files}</td>
                  <td>{r.missing ?? "—"}</td>
                  <td>{r.verdict ? <Badge tone={VERDICT_TONE[r.confirmed_verdict ?? r.verdict]}>{(r.confirmed_verdict ?? r.verdict).replace("_", " ")}{r.confirmed_verdict ? " ✓" : ""}</Badge> : "—"}</td>
                  <td>{r.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}

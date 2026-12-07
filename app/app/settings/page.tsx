import Link from "next/link";
import { activeTenant } from "@/app/_lib/tenant";
import { requireUser } from "@/app/_lib/session";
import { Card, Empty, PageTitle } from "@/app/_components/ui";
import { can } from "@/lib/auth/roles";
import { sql, withUser } from "@/lib/db";
import { ALERT_SHARE } from "@/lib/ai/budget-alert";
import { saveConfig, setOutreachPaused } from "./actions";

/** Tenant settings (admin, operator): kill switch, budget, mailbox, config editor. */
export default async function SettingsPage({ searchParams }: PageProps<"/app/settings">) {
  const user = await requireUser();
  const tenant = await activeTenant(user);
  if (!tenant || !can(user.memberships, tenant.id, "client_admin")) return <Empty>Settings are for admins.</Empty>;
  const { error, saved } = await searchParams;
  const { spend, mailbox } = await withUser(sql(), user.id, async (tx) => ({
    spend: Number((await tx<{ usd: string | null }[]>`select sum(cost_usd) usd from ai_calls where tenant_id = ${tenant.id} and created_at >= date_trunc('month', now())`)[0]?.usd ?? 0),
    mailbox: (await tx<{ address: string; connected_at: Date | null; last_error: string | null }[]>`select address, connected_at, last_error from mailboxes where tenant_id = ${tenant.id} and active order by connected_at desc nulls last limit 1`)[0],
  }));
  const cap = Number((tenant.config.budget as { monthly_ai_usd_cap?: number } | undefined)?.monthly_ai_usd_cap ?? 50);
  const pct = Math.round((100 * spend) / cap);

  return (
    <div className="space-y-6">
      <PageTitle sub={`${tenant.name} · every change here is logged`}>Settings</PageTitle>
      {typeof error === "string" && <p role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900">Not saved: {error}</p>}
      {typeof saved === "string" && <p role="status" className="rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">{saved === "none" ? "No changes." : `Saved: ${saved.split(",").join(", ")}.`}</p>}

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <h2 className="text-sm font-semibold">Outreach</h2>
          <p className={`mt-1 text-sm ${tenant.outreach_paused ? "text-red-700" : "text-emerald-700"}`} data-testid="outreach-state">{tenant.outreach_paused ? "Paused" : "Active"}</p>
          <p className="mt-1 text-xs text-zinc-500">Pausing stops drafting and follow-ups at once. Replies and opt-outs are still processed.</p>
          <form action={setOutreachPaused} className="mt-3">
            <input type="hidden" name="paused" value={tenant.outreach_paused ? "false" : "true"} />
            <button className={`rounded-md px-3 py-1.5 text-sm font-medium text-white ${tenant.outreach_paused ? "bg-zinc-900" : "bg-red-700"}`}>
              {tenant.outreach_paused ? "Resume outreach" : "Pause all outreach"}
            </button>
          </form>
        </Card>
        <Card>
          <h2 className="text-sm font-semibold">AI budget this month</h2>
          <p className={`mt-1 text-sm ${pct >= 100 ? "text-red-700" : pct >= ALERT_SHARE * 100 ? "text-amber-700" : ""}`}>${spend.toFixed(2)} of ${cap} ({pct}%)</p>
          <p className="mt-1 text-xs text-zinc-500">Alert by email at {ALERT_SHARE * 100}%; AI jobs wait at 100%. Change <code>budget.monthly_ai_usd_cap</code> below.</p>
        </Card>
        <Card>
          <h2 className="text-sm font-semibold">Mailbox</h2>
          <p className="mt-1 text-sm">{mailbox?.connected_at ? mailbox.address : "Not connected"}</p>
          {mailbox?.last_error && <p className="mt-1 text-xs text-red-700">{mailbox.last_error}</p>}
          <Link className="mt-3 inline-block text-sm underline" href="/app/outreach">Manage on Outreach</Link>
        </Card>
      </div>

      <Card>
        <h2 className="text-sm font-semibold">Configuration</h2>
        <p className="mt-1 text-xs text-zinc-500">
          Capabilities, approved claims, exclusions, sending rules, radar and automation switches. Values starting with <code>TO_</code> are still to confirm and are never used in emails. The slug cannot change.
        </p>
        <form action={saveConfig} className="mt-3 space-y-2">
          <textarea name="config" aria-label="Tenant configuration (JSON)" spellCheck={false} rows={28} defaultValue={JSON.stringify(tenant.config, null, 2)} className="w-full rounded-md border border-zinc-300 p-2 font-mono text-xs" />
          <button className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white">Save configuration</button>
        </form>
      </Card>
    </div>
  );
}

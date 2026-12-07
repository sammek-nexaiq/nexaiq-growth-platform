import { requireUser } from "@/app/_lib/session";
import { isOperator } from "@/lib/auth/roles";
import { sql, withUser } from "@/lib/db";
import { isPlaceholder } from "@/lib/tenant/config";
import { enqueueTestJob } from "./actions";
import { AutoRefresh } from "./auto-refresh";
import { WeekPanel } from "./week-panel";
import { activeTenant } from "@/app/_lib/tenant";
import { addDays, baselines, needsYou, weekMetrics, weekStart } from "@/lib/metrics/week";

type TenantRow = { id: string; slug: string; name: string; outreach_paused: boolean; config: Record<string, unknown> };
type JobRow = { id: string; type: string; status: string; attempts: number; created_at: Date; updated_at: Date; last_error: string | null };

const fmt = (d: Date) =>
  new Date(d).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", dateStyle: "short", timeStyle: "medium" });

/** Phase 0 dashboard: seeded tenant (read under RLS) and the worker check. */
export default async function Dashboard() {
  const user = await requireUser();
  const operator = isOperator(user.memberships);

  // Every read runs as app_user under RLS: the page shows only what this user may see.
  const { tenants, weights, codes, jobs } = await withUser(sql(), user.id, async (tx) => ({
    tenants: await tx<TenantRow[]>`select id, slug, name, outreach_paused, config from tenants order by slug`,
    weights: await tx<{ tenant_id: string; version: number }[]>`select tenant_id, version from scoring_weights`,
    codes: await tx<{ tenant_id: string }[]>`select tenant_id from capability_codes`,
    jobs: operator
      ? await tx<JobRow[]>`select id, type, status, attempts, created_at, updated_at, last_error from jobs order by id desc limit 8`
      : [],
  }));

  const tenant = await activeTenant(user);
  const week = tenant
    ? await withUser(sql(), user.id, async (tx) => {
        const from = weekStart(new Date());
        return {
          thisWeek: await weekMetrics(tx, tenant.id, from),
          lastWeek: await weekMetrics(tx, tenant.id, addDays(from, -7)),
          base: await baselines(tx, tenant.id),
          needs: await needsYou(tx, tenant.id),
        };
      })
    : null;

  const pending = (jobs ?? []).some((j) => j.status === "queued" || j.status === "running");

  return (
    <div className="space-y-10">
      <AutoRefresh active={pending} />
      {week && <WeekPanel {...week} />}

      <section>
        <h1 className="text-lg font-semibold">Tenants</h1>
        {(tenants ?? []).length === 0 ? (
          <p className="mt-2 text-sm text-zinc-600">No tenant visible to this account. Ask the operator for access.</p>
        ) : (
          tenants.map((t) => {
            const cfg = t.config;
            const claims = (cfg.approved_claims as { id: string; status: string }[] | undefined) ?? [];
            const processes = ((cfg.capabilities as { processes?: { label: string }[] })?.processes ?? []).map((p) => p.label);
            const w = (weights ?? []).filter((x) => x.tenant_id === t.id);
            const nCodes = (codes ?? []).filter((x) => x.tenant_id === t.id).length;
            const todo = JSON.stringify(cfg).match(/TO_[A-Z_]+/g)?.length ?? 0;
            return (
              <div key={t.id} data-testid={`tenant-${t.slug}`} className="mt-3 rounded-lg border border-zinc-200 bg-white p-5">
                <div className="flex items-baseline justify-between">
                  <h2 className="font-medium">{t.name} <span className="text-sm text-zinc-500">/{t.slug}</span></h2>
                  <span className={`text-xs ${t.outreach_paused ? "text-red-700" : "text-emerald-700"}`}>
                    outreach {t.outreach_paused ? "paused" : "active"}
                  </span>
                </div>
                {typeof cfg.description === "string" && <p className="mt-2 text-sm text-zinc-700">{cfg.description}</p>}
                <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
                  <div><dt className="text-zinc-500">Processes</dt><dd>{processes.length}</dd></div>
                  <div><dt className="text-zinc-500">Capability codes</dt><dd>{nCodes}</dd></div>
                  <div><dt className="text-zinc-500">Scoring weights</dt><dd>{w.map((x) => `v${x.version}`).join(", ") || "none"}</dd></div>
                  <div><dt className="text-zinc-500">Fields to confirm</dt><dd>{todo}</dd></div>
                </dl>
                <p className="mt-3 text-xs text-zinc-500">
                  Claims: {claims.map((c) => `${c.id} (${isPlaceholder(c.status) ? "to confirm" : c.status})`).join(" · ")}
                </p>
              </div>
            );
          })
        )}
      </section>

      {operator && (
        <section>
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold">Worker check</h2>
            {tenants?.[0] && (
              <form action={enqueueTestJob}>
                <input type="hidden" name="tenant_id" value={tenants[0].id} />
                <button className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700">
                  Enqueue test job
                </button>
              </form>
            )}
          </div>
          <p className="mt-1 text-sm text-zinc-600">The app only writes a row to <code>jobs</code>; the worker claims and runs it.</p>
          <table className="mt-3 w-full overflow-hidden rounded-lg border border-zinc-200 bg-white text-sm" data-testid="jobs">
            <thead className="bg-zinc-100 text-left text-zinc-600">
              <tr><th className="px-3 py-2">#</th><th className="px-3 py-2">Type</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Attempts</th><th className="px-3 py-2">Created (IST)</th><th className="px-3 py-2">Updated (IST)</th></tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id} className="border-t border-zinc-100">
                  <td className="px-3 py-2">{j.id}</td>
                  <td className="px-3 py-2">{j.type}</td>
                  <td className={`px-3 py-2 font-medium ${j.status === "done" ? "text-emerald-700" : j.status === "failed" ? "text-red-700" : "text-amber-700"}`} title={j.last_error ?? undefined}>{j.status}</td>
                  <td className="px-3 py-2">{j.attempts}</td>
                  <td className="px-3 py-2">{fmt(j.created_at)}</td>
                  <td className="px-3 py-2">{fmt(j.updated_at)}</td>
                </tr>
              ))}
              {(jobs ?? []).length === 0 && <tr><td colSpan={6} className="px-3 py-4 text-zinc-500">No jobs yet.</td></tr>}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

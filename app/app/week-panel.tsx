import Link from "next/link";
import { Card } from "@/app/_components/ui";
import { METRICS, type MetricKey, type Week } from "@/lib/metrics/week";

function fmt(v: number | null | undefined, unit: string): string {
  if (v == null) return "—";
  if (unit === "USD") return `$${v.toFixed(2)}`;
  const suffix = unit === "%" ? "%" : unit === "h" ? " h" : "";
  return `${v.toLocaleString("en-US")}${suffix}`;
}

const LOWER_IS_BETTER: MetricKey[] = ["hours_to_first_answer", "ai_spend_usd"];

/** This week vs last week vs baseline, and what needs a person. */
export function WeekPanel({ thisWeek, lastWeek, base, needs }: { thisWeek: Week; lastWeek: Week; base: Partial<Record<MetricKey, number>>; needs: { label: string; count: number; href: string }[] }) {
  return (
    <section className="grid gap-6 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <h2 className="mb-3 text-sm font-semibold">This week</h2>
        <table className="w-full text-sm" data-testid="week-metrics">
          <thead className="text-xs text-zinc-500">
            <tr>
              <th className="text-left font-normal">Metric</th>
              <th className="text-right font-normal">This week</th>
              <th className="text-right font-normal">Last week</th>
              <th className="text-right font-normal">Baseline</th>
            </tr>
          </thead>
          <tbody>
            {METRICS.map((m) => {
              const v = thisWeek[m.key];
              const b = base[m.key];
              const better = v != null && b != null ? (LOWER_IS_BETTER.includes(m.key) ? v <= b : v >= b) : null;
              const tone = better === null ? "" : better ? "text-emerald-700" : "text-amber-700";
              return (
                <tr key={m.key} className="border-t border-zinc-100" data-metric={m.key}>
                  <td className="py-1.5">{m.label}</td>
                  <td className={`text-right font-medium ${tone}`}>{fmt(v, m.unit)}</td>
                  <td className="text-right text-zinc-600">{fmt(lastWeek[m.key], m.unit)}</td>
                  <td className="text-right text-zinc-500">{fmt(b, m.unit)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
      <Card>
        <h2 className="mb-3 text-sm font-semibold">Needs you</h2>
        {needs.length === 0 ? (
          <p className="text-sm text-zinc-500">Nothing waiting.</p>
        ) : (
          <ul className="space-y-2 text-sm" data-testid="needs-you">
            {needs.map((n) => (
              <li key={n.label}>
                <Link className="hover:underline" href={n.href}>
                  <b>{n.count}</b> {n.label}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </section>
  );
}

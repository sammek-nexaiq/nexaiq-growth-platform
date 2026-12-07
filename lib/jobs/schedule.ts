/**
 * Worker schedule (BUILD_PACK §7), times in Asia/Kolkata. Each firing only
 * enqueues a job, keyed so a restart or double fire never duplicates work.
 * Entries whose job type has no handler yet are skipped by the worker.
 */
export type Schedule = {
  type: string;
  cron: string; // croner pattern (sec optional; here: min hour dom month dow)
  perTenant: boolean;
  /** Idempotency period for the key, e.g. ISO week for weekly jobs. */
  period: "slot" | "day" | "isoweek" | "month";
};

export const TIMEZONE = "Asia/Kolkata";

export const SCHEDULES: Schedule[] = [
  { type: "heartbeat", cron: "*/15 * * * *", perTenant: false, period: "slot" },
  { type: "discovery", cron: "0 2 * * 2", perTenant: true, period: "isoweek" },
  { type: "gmail-poll", cron: "*/5 * * * *", perTenant: true, period: "slot" },
  { type: "followups", cron: "7 * * * *", perTenant: true, period: "slot" },
  { type: "sheet-mirror", cron: "0 0 * * *", perTenant: true, period: "day" },
  { type: "digest", cron: "0 8 * * 1", perTenant: true, period: "isoweek" },
  { type: "lessons", cron: "0 2 * * 1", perTenant: true, period: "isoweek" },
  { type: "radar", cron: "0 2 2 * *", perTenant: true, period: "month" },
];

/** Parts of a date in the given time zone. */
function zoned(d: Date, tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, min: +p.minute };
}

/** ISO-8601 week label, e.g. 2026-W50, for a calendar date. */
export function isoWeek(y: number, m: number, d: number): string {
  const date = new Date(Date.UTC(y, m - 1, d));
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Period label for a firing time, evaluated in the schedule's time zone. */
export function periodLabel(period: Schedule["period"], at: Date, tz = TIMEZONE): string {
  const z = zoned(at, tz);
  switch (period) {
    case "slot":
      return `${z.y}-${pad(z.m)}-${pad(z.d)}T${pad(z.h)}:${pad(z.min)}`;
    case "day":
      return `${z.y}-${pad(z.m)}-${pad(z.d)}`;
    case "isoweek":
      return isoWeek(z.y, z.m, z.d);
    case "month":
      return `${z.y}-${pad(z.m)}`;
  }
}

/** Idempotency key: type, tenant (or "global") and period, e.g. discovery:meditec:2026-W50. */
export function idempotencyKey(s: Schedule, tenantSlug: string | null, at: Date): string {
  return `${s.type}:${tenantSlug ?? "global"}:${periodLabel(s.period, at)}`;
}

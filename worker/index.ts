import { Cron } from "croner";
import { createServer } from "node:http";
import { closeDb, sql } from "@/lib/db";
import { env } from "@/lib/env";
import { handlers } from "@/lib/jobs/handlers";
import { claim, enqueue, recoverStuck, requeue, type Job } from "@/lib/jobs/queue";
import { runJob } from "@/lib/jobs/runner";
import { SCHEDULES, TIMEZONE, idempotencyKey, type Schedule } from "@/lib/jobs/schedule";
import { automationEnabled } from "@/lib/tenant/automation";

/**
 * Railway worker: health endpoint, scheduler (enqueue only) and job loop.
 * BUILD_PACK §7.
 */
const TICK_MS = 10_000;
const CLAIM_LIMIT = 5;
const HEALTH_STALE_MS = 2 * 60_000;
const SHUTDOWN_GRACE_MS = 25_000;

const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));

const db = sql();
const concurrency = env().WORKER_CONCURRENCY;
const running = new Map<string, Promise<void>>();
const abort = new AbortController();
let lastTickAt = 0;
let stopping = false;
let ticking = false;

// ───────────── Job loop ─────────────
async function tick(): Promise<void> {
  if (stopping || ticking) return;
  ticking = true;
  try {
    const recovered = await recoverStuck(db, 30);
    if (recovered) log("recovered stuck jobs", { count: recovered });

    const free = Math.min(CLAIM_LIMIT, concurrency - running.size);
    const jobs = free > 0 ? await claim(db, free) : [];
    for (const job of jobs) start(job);
    lastTickAt = Date.now();
  } catch (e) {
    log("tick failed", { error: e instanceof Error ? e.message : String(e) });
  } finally {
    ticking = false;
  }
}

function start(job: Job): void {
  log("job start", { id: job.id, type: job.type });
  const p = runJob(db, job, handlers, abort.signal)
    .then((outcome) => log("job end", { id: job.id, type: job.type, outcome }))
    .finally(() => {
      running.delete(job.id);
      if (!stopping) void tick(); // pick up the next job without waiting 10 s
    });
  running.set(job.id, p);
}

// ───────────── Scheduler ─────────────
async function fire(s: Schedule, at: Date): Promise<void> {
  try {
    const tenants = s.perTenant
      ? await db<{ id: string; slug: string; config: unknown }[]>`select id, slug, config from tenants order by slug`
      : [{ id: null, slug: null, config: null }];
    for (const t of tenants) {
      if (s.perTenant && !automationEnabled(t.config, s.type)) continue; // off until switched on in config
      const key = idempotencyKey(s, t.slug, at);
      const id = await enqueue(db, { type: s.type, tenantId: t.id, idempotencyKey: key });
      log(id ? "scheduled" : "schedule dedup", { type: s.type, key });
    }
  } catch (e) {
    log("schedule failed", { type: s.type, error: e instanceof Error ? e.message : String(e) });
  }
}

const crons: Cron[] = [];
for (const s of SCHEDULES) {
  if (!handlers[s.type]) {
    log("schedule skipped: no handler yet", { type: s.type });
    continue;
  }
  crons.push(new Cron(s.cron, { timezone: TIMEZONE, protect: true }, (self: Cron) => fire(s, self.currentRun() ?? new Date())));
}

// ───────────── Health ─────────────
const server = createServer(async (req, res) => {
  if (req.method !== "GET" || req.url !== "/health") {
    res.writeHead(404).end();
    return;
  }
  let healthy = !stopping && Date.now() - lastTickAt < HEALTH_STALE_MS;
  if (healthy) {
    try {
      await db`select 1`;
    } catch {
      healthy = false;
    }
  }
  // No data in the body: status only.
  res.writeHead(healthy ? 200 : 503, { "content-type": "text/plain" }).end(healthy ? "ok" : "unhealthy");
});

// ───────────── Shutdown ─────────────
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log("shutdown", { signal, running: running.size });
  clearInterval(loop);
  crons.forEach((c) => c.stop());

  const inFlight = [...running.keys()];
  const settled = Promise.allSettled([...running.values()]);
  const timedOut = await Promise.race([
    settled.then(() => false),
    new Promise<boolean>((r) => setTimeout(() => r(true), SHUTDOWN_GRACE_MS)),
  ]);
  if (timedOut) {
    abort.abort();
    const left = inFlight.filter((id) => running.has(id));
    await requeue(db, left).catch(() => {});
    log("requeued unfinished jobs", { ids: left });
  }
  server.close();
  await closeDb();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

// ───────────── Boot ─────────────
const port = env().PORT;
server.listen(port, "0.0.0.0", () => log("worker listening", { port, concurrency }));
void tick(); // first tick at boot so /health is green before Railway's first probe
const loop = setInterval(() => void tick(), TICK_MS);

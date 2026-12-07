import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type postgres from "postgres";
import { enqueue } from "../jobs/queue";
import { appendChunk, blobLength, createBlob } from "../storage";
import { fileDecl, intakeForm, type FileDecl } from "./form";

/**
 * Intake submission in three steps (the browser drives them):
 * start (form + Turnstile → intake 'uploading' + file slots), chunks, finish
 * (all bytes present → 'received', extraction and notifications queued).
 * The upload secret is returned once and stored hashed.
 */
const sha = (v: string) => createHash("sha256").update(v).digest("hex");

export type IntakeLimits = { maxFiles: number; maxFileMb: number };
export type StartResult =
  | { ok: true; intakeId: string; uploadSecret: string; files: { id: string; name: string; bytes: number }[] }
  | { ok: false; error: string; status: number; issues?: Record<string, string> };

export function intakeLimits(config: unknown): IntakeLimits {
  const i = (config as { intake?: { max_files?: number; max_file_mb?: number } })?.intake ?? {};
  return { maxFiles: i.max_files ?? 5, maxFileMb: i.max_file_mb ?? 25 };
}

export async function startIntake(
  sql: postgres.Sql,
  slug: string,
  body: { form: unknown; files?: unknown; token?: string | null },
  ctx: { ip: string | null; turnstileOk: boolean },
): Promise<StartResult> {
  const [t] = await sql<{ id: string; config: unknown }[]>`select id, config from tenants where slug = ${slug}`;
  if (!t) return { ok: false, error: "unknown form", status: 404 };
  if (!ctx.turnstileOk) return { ok: false, error: "Please complete the check and try again.", status: 400 };

  const parsed = intakeForm.safeParse(body.form);
  if (!parsed.success) {
    const issues = Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0] ?? "form"), i.message]));
    return { ok: false, error: "Please check the highlighted fields.", status: 422, issues };
  }
  const form = parsed.data;
  if (form.website) return { ok: false, error: "rejected", status: 400 };

  const limits = intakeLimits(t.config);
  const files = (Array.isArray(body.files) ? body.files : []).map((f) => fileDecl.safeParse(f));
  if (files.length > limits.maxFiles) return { ok: false, error: `At most ${limits.maxFiles} files.`, status: 422 };
  const bad = files.find((f) => !f.success);
  if (bad && !bad.success) return { ok: false, error: bad.error.issues[0]?.message ?? "File not accepted", status: 422 };
  const decls = files.map((f) => f.data as FileDecl);
  if (decls.some((f) => f.bytes > limits.maxFileMb * 1024 * 1024)) return { ok: false, error: `Each file can be at most ${limits.maxFileMb} MB.`, status: 422 };

  const ipHash = ctx.ip ? sha(`${slug}:${ctx.ip}`) : null;
  if (ipHash) {
    const [{ n }] = await sql<{ n: number }[]>`select count(*)::int n from intakes where ip_hash = ${ipHash} and created_at > now() - interval '1 hour'`;
    if (n >= 5) return { ok: false, error: "Too many requests from this network. Please try again later.", status: 429 };
  }

  // The outreach token (?t=) ties the intake to the firm and the email that brought them.
  const [seq] = body.token && /^[a-f0-9]{16,64}$/.test(body.token)
    ? await sql<{ id: string; firm_id: string }[]>`select id, firm_id from outreach_sequences where tenant_id = ${t.id} and intake_token = ${body.token}`
    : [];

  const secret = randomBytes(24).toString("hex");
  const { website: _hp, door, name, company, email, country, ...rest } = form;
  void _hp;
  return sql.begin(async (tx) => {
    const [row] = await tx<{ id: string }[]>`
      insert into intakes (tenant_id, door, firm_id, sequence_id, contact_name, company, email, country, form, status, upload_secret_hash, ip_hash, source)
      values (${t.id}, ${door}, ${seq?.firm_id ?? null}, ${seq?.id ?? null}, ${name}, ${company}, ${email}, ${country},
              ${tx.json(rest as postgres.JSONValue)}, 'uploading', ${sha(secret)}, ${ipHash}, ${seq ? "outreach email" : (rest.heard ?? null)})
      returning id`;
    const out: { id: string; name: string; bytes: number }[] = [];
    for (const f of decls) {
      const path = `${t.id}/${row.id}/${randomBytes(6).toString("hex")}-${f.name.replace(/[^\w.-]+/g, "_")}`;
      const [file] = await tx<{ id: string }[]>`
        insert into intake_files (tenant_id, intake_id, storage_path, filename, mime, bytes) values (${t.id}, ${row.id}, ${path}, ${f.name}, ${f.mime}, ${f.bytes}) returning id`;
      await createBlob(tx as unknown as postgres.Sql, t.id, row.id, path);
      out.push({ id: file.id, name: f.name, bytes: f.bytes });
    }
    return { ok: true as const, intakeId: row.id, uploadSecret: secret, files: out };
  });
}

async function authorise(sql: postgres.Sql, intakeId: string, secret: string) {
  if (!/^[0-9a-f-]{36}$/.test(intakeId)) return null;
  const [i] = await sql<{ id: string; tenant_id: string; status: string; firm_id: string | null }[]>`
    select id, tenant_id, status, firm_id from intakes where id = ${intakeId} and upload_secret_hash = ${sha(secret)}`;
  return i ?? null;
}

export async function uploadChunk(sql: postgres.Sql, intakeId: string, secret: string, fileId: string, offset: number, chunk: Uint8Array): Promise<{ ok: boolean; stored?: number; error?: string }> {
  const i = await authorise(sql, intakeId, secret);
  if (!i || i.status !== "uploading") return { ok: false, error: "upload not open" };
  const [f] = await sql<{ storage_path: string; bytes: number }[]>`select storage_path, bytes from intake_files where id = ${fileId} and intake_id = ${intakeId}`;
  if (!f) return { ok: false, error: "unknown file" };
  if (offset < 0 || offset + chunk.length > f.bytes) return { ok: false, error: "chunk outside the declared size" };
  try {
    return { ok: true, stored: await appendChunk(sql, f.storage_path, offset, chunk) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function finishIntake(sql: postgres.Sql, intakeId: string, secret: string): Promise<{ ok: boolean; error?: string }> {
  const i = await authorise(sql, intakeId, secret);
  if (!i) return { ok: false, error: "unknown intake" };
  if (i.status !== "uploading") return { ok: true }; // already finished
  const files = await sql<{ id: string; storage_path: string; bytes: number }[]>`select id, storage_path, bytes from intake_files where intake_id = ${intakeId}`;
  for (const f of files) {
    if ((await blobLength(sql, f.storage_path)) !== f.bytes) return { ok: false, error: "a file did not finish uploading" };
  }
  await sql.begin(async (tx) => {
    await tx`update intake_files set complete = true where intake_id = ${intakeId}`;
    await tx`update intakes set status = 'received', submitted_at = now() where id = ${intakeId}`;
    if (i.firm_id) await tx`insert into pipeline_events (tenant_id, firm_id, stage, note) values (${i.tenant_id}, ${i.firm_id}, 'intake', 'specification submitted')`;
  });
  await enqueue(sql, { type: "intake-extract", tenantId: i.tenant_id, payload: { intake_id: intakeId }, idempotencyKey: `intake-extract:${intakeId}` });
  await enqueue(sql, { type: "intake-notify", tenantId: i.tenant_id, payload: { intake_id: intakeId }, idempotencyKey: `intake-notify:${intakeId}` });
  return { ok: true };
}

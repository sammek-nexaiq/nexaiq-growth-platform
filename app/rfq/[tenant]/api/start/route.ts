import { NextResponse } from "next/server";
import { verifyTurnstile } from "@/lib/connectors/turnstile";
import { sql } from "@/lib/db";
import { startIntake } from "@/lib/intake/submit";

/** Step 1 of an intake: form + Turnstile → intake id, upload secret and file slots. */
export async function POST(req: Request, ctx: RouteContext<"/rfq/[tenant]/api/start">) {
  const { tenant } = await ctx.params;
  const body = (await req.json().catch(() => null)) as { form?: unknown; files?: unknown; token?: string; turnstile?: string } | null;
  if (!body) return NextResponse.json({ ok: false, error: "bad request" }, { status: 400 });
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
  const turnstileOk = await verifyTurnstile(String(body.turnstile ?? ""), ip).catch(() => false);
  const res = await startIntake(sql(), tenant, { form: body.form, files: body.files, token: body.token ?? null }, { ip, turnstileOk });
  return NextResponse.json(res, { status: res.ok ? 200 : res.status });
}

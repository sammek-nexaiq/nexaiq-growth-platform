import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { finishIntake } from "@/lib/intake/submit";

/** Step 3: all files stored → intake received; extraction and emails are queued for the worker. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { intakeId?: string; secret?: string } | null;
  const res = await finishIntake(sql(), String(body?.intakeId ?? ""), String(body?.secret ?? ""));
  return NextResponse.json(res, { status: res.ok ? 200 : 400 });
}

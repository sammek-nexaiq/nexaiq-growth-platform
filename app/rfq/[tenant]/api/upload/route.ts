import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { uploadChunk } from "@/lib/intake/submit";
import { CHUNK_BYTES } from "@/lib/storage";

/** Step 2: one chunk (≤ 3 MB) of one file. Headers carry the intake, secret, file and offset. */
export async function POST(req: Request) {
  const h = req.headers;
  const intakeId = h.get("x-intake") ?? "";
  const secret = h.get("x-upload-secret") ?? "";
  const fileId = h.get("x-file") ?? "";
  const offset = Number(h.get("x-offset") ?? "-1");
  const chunk = new Uint8Array(await req.arrayBuffer());
  if (chunk.length === 0 || chunk.length > CHUNK_BYTES) return NextResponse.json({ ok: false, error: "bad chunk size" }, { status: 400 });
  const res = await uploadChunk(sql(), intakeId, secret, fileId, offset, chunk).catch((e: Error) => ({ ok: false, error: e.message }));
  return NextResponse.json(res, { status: res.ok ? 200 : 400 });
}

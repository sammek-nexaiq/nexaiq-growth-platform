import { NextResponse } from "next/server";
import { requireUser } from "@/app/_lib/session";
import { can } from "@/lib/auth/roles";
import { sql } from "@/lib/db";
import { readBlob } from "@/lib/storage";

/** Private intake file download: role-checked, always as an attachment (never rendered inline). */
export async function GET(_req: Request, ctx: RouteContext<"/app/intake/[id]/files/[fileId]">) {
  const { id, fileId } = await ctx.params;
  const user = await requireUser();
  const [f] = await sql()<{ tenant_id: string; storage_path: string; filename: string; complete: boolean }[]>`
    select tenant_id, storage_path, filename, complete from intake_files where id = ${fileId} and intake_id = ${id}`;
  if (!f || !f.complete || !can(user.memberships, f.tenant_id, "client_viewer")) return new NextResponse("Not found", { status: 404 });
  const data = await readBlob(sql(), f.storage_path);
  if (!data) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(data), {
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${f.filename.replace(/[^\w.-]+/g, "_")}"`,
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
    },
  });
}

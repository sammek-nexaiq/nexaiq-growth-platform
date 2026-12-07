import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { unsubscribeByToken } from "@/lib/outreach/unsubscribe";

/** RFC 8058 one-click unsubscribe: mail clients POST here (List-Unsubscribe-Post). */
export async function POST(_req: Request, ctx: RouteContext<"/u/[token]/one-click">) {
  const { token } = await ctx.params;
  await unsubscribeByToken(sql(), token, "one-click");
  return new NextResponse(null, { status: 200 });
}

/** A plain GET (a person clicking the header link) shows the confirm page; nothing changes on GET. */
export async function GET(req: Request, ctx: RouteContext<"/u/[token]/one-click">) {
  const { token } = await ctx.params;
  return NextResponse.redirect(new URL(`/u/${encodeURIComponent(token)}`, req.url));
}

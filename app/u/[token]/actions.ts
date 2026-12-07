"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { sql } from "@/lib/db";
import { unsubscribeByToken } from "@/lib/outreach/unsubscribe";

export async function unsubscribe(formData: FormData): Promise<void> {
  const token = z.string().max(64).parse(formData.get("token"));
  const ok = await unsubscribeByToken(sql(), token, "page");
  redirect(`/u/${encodeURIComponent(token)}?${ok ? "done=1" : "unknown=1"}`);
}

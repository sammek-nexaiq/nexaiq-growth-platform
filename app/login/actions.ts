"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { SESSION_COOKIE, sessionId } from "@/app/_lib/session";
import { requestLogin, revokeSession } from "@/lib/auth/magic-link";
import { sendEmail } from "@/lib/connectors/email";
import { sql } from "@/lib/db";

/** Sends a magic link to an existing (invited) user. Same response for every outcome. */
export async function sendMagicLink(formData: FormData): Promise<void> {
  const email = z.string().trim().toLowerCase().email().max(254).safeParse(formData.get("email"));
  if (!email.success) redirect("/login?error=invalid");

  const appUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (!appUrl) throw new Error("NEXT_PUBLIC_APP_URL is not set");

  const outcome = await requestLogin(sql(), email.data, appUrl, async (m) => {
    const res = await sendEmail(m);
    // The error text is the provider's status/message or a config hint; it never holds the key.
    if (!res.ok) console.error("login email error:", res.error);
    return res;
  });
  if (outcome === "send_failed") console.error("login email failed to send");
  redirect("/login?sent=1");
}

export async function signOut(): Promise<void> {
  await revokeSession(sql(), await sessionId());
  (await cookies()).delete(SESSION_COOKIE);
  redirect("/login");
}

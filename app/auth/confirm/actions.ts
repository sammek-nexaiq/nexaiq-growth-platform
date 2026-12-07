"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE, sessionId } from "@/app/_lib/session";
import { consumeLoginToken, getSessionUser, SESSION_TTL_DAYS } from "@/lib/auth/magic-link";
import { sql } from "@/lib/db";

/** Consumes the token on POST only, so mail scanners that prefetch the link can't burn it. */
export async function confirmLogin(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "");
  const session = await consumeLoginToken(sql(), token);
  if (!session) {
    // A double-submitted "Continue" finds its token already used; the first submit already signed this browser in.
    if (await getSessionUser(sql(), await sessionId())) redirect("/app");
    redirect("/login?error=link");
  }

  (await cookies()).set(SESSION_COOKIE, session.sessionId, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_DAYS * 24 * 3600,
  });
  redirect("/app");
}

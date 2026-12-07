import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic check only: no session cookie → /login. The session itself is
 * validated against the database in server code (app/_lib/session.ts).
 */
export function proxy(request: NextRequest) {
  if (!request.cookies.get("nx_session")) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ["/app/:path*"] };

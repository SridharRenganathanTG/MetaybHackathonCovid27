import { NextResponse, type NextRequest } from "next/server";
import { PASS_COOKIE, PASSCODE_HEADER, passToken, same } from "@/lib/access";

/**
 * With DEMO_PASSCODE set, every page and API route needs the unlock cookie (from /unlock) or, for the agent's
 * server, the passcode header. Without it, nothing changes.
 */
export function proxy(request: NextRequest) {
  const passcode = process.env.DEMO_PASSCODE;
  if (!passcode) return NextResponse.next();
  if (same(request.headers.get(PASSCODE_HEADER), passcode)) return NextResponse.next();
  if (same(request.cookies.get(PASS_COOKIE)?.value, passToken(passcode))) return NextResponse.next();

  if (request.nextUrl.pathname.startsWith("/api/")) {
    return Response.json({ error: "Passcode required" }, { status: 401 });
  }
  const unlock = new URL("/unlock", request.url);
  unlock.searchParams.set("next", request.nextUrl.pathname + request.nextUrl.search);
  return NextResponse.redirect(unlock);
}

export const config = {
  // Open: the unlock page itself, the sample StockPilot app (MetaMate's own browser opens it without the
  // cookie), Next's assets and files from public/ (anything with an extension).
  matcher: ["/((?!unlock|api/unlock|stockpilot|_next/|.*\\.\\w+$).*)"],
};

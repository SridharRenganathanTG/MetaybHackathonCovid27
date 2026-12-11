import { PASS_COOKIE, passToken, same } from "@/lib/access";

/**
 * Only a path on this site. Browsers read "/\evil.com" like "//evil.com", so backslashes and control
 * characters are refused, and the resolved URL must still be on our own origin.
 */
function safeNext(raw: string, base: string) {
  if (!raw.startsWith("/") || /[\\\x00-\x1f]/.test(raw)) return "/";
  try {
    const target = new URL(raw, base);
    // "/.//evil.com" normalizes to the path "//evil.com", which would leave the site when resolved again.
    if (target.origin !== new URL(base).origin || target.pathname.startsWith("//")) return "/";
    return target.pathname + target.search + target.hash;
  } catch {
    return "/";
  }
}

/** The /unlock form posts here: a right passcode sets the cookie proxy.ts checks, then goes on to the page. */
export async function POST(request: Request) {
  const form = await request.formData();
  const passcode = process.env.DEMO_PASSCODE;
  const next = safeNext(String(form.get("next") ?? "/"), request.url);

  if (!passcode || !same(String(form.get("passcode") ?? ""), passcode)) {
    const back = new URL("/unlock", request.url);
    back.searchParams.set("next", next);
    back.searchParams.set("wrong", "1");
    return Response.redirect(back, 303);
  }
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return new Response(null, {
    status: 303,
    headers: {
      location: new URL(next, request.url).toString(),
      "set-cookie": `${PASS_COOKIE}=${passToken(passcode)}; Path=/; Max-Age=${60 * 60 * 24 * 30}; HttpOnly; SameSite=Lax${secure}`,
    },
  });
}

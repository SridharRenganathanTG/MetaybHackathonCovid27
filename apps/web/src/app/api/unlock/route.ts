import { PASS_COOKIE, passToken, same } from "@/lib/access";

/** The /unlock form posts here: a right passcode sets the cookie proxy.ts checks, then goes on to the page. */
export async function POST(request: Request) {
  const form = await request.formData();
  const passcode = process.env.DEMO_PASSCODE;
  const raw = String(form.get("next") ?? "/");
  // Only paths on this site, never "//evil.com".
  const next = raw.startsWith("/") && !raw.startsWith("//") ? raw : "/";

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

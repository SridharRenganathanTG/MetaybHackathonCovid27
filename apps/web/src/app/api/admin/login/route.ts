import { ADMIN_COOKIE } from "@/lib/admin";
import { LoginBody, login, TOKEN_TTL_S } from "@/lib/server/auth";

/** The /admin login form posts here: a right password puts the admin JWT in an httpOnly cookie. */
export async function POST(request: Request) {
  const form = LoginBody.safeParse(Object.fromEntries(await request.formData()));
  const token = form.success ? await login(form.data) : null;

  if (!token) return Response.redirect(new URL("/admin?wrong=1", request.url), 303);
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return new Response(null, {
    status: 303,
    headers: {
      location: new URL("/admin", request.url).toString(),
      "set-cookie": `${ADMIN_COOKIE}=${token}; Path=/; Max-Age=${TOKEN_TTL_S}; HttpOnly; SameSite=Lax${secure}`,
    },
  });
}

import { z } from "zod";
import { ADMIN_COOKIE, API_URL } from "@/lib/admin";

const Form = z.object({ username: z.string().trim().min(1).max(200), password: z.string().min(1).max(1000) });
const Reply = z.object({ success: z.literal(true), data: z.object({ token: z.string().min(1) }) });

/** The /admin login form posts here: the API checks the password; its token goes in an httpOnly cookie. */
export async function POST(request: Request) {
  const form = Form.safeParse(Object.fromEntries(await request.formData()));
  const reply = form.success
    ? Reply.safeParse(
        await fetch(`${API_URL}/api/v1/admin/login`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(form.data),
        })
          .then((r) => r.json())
          .catch(() => null),
      )
    : null;

  if (!reply?.success) return Response.redirect(new URL("/admin?wrong=1", request.url), 303);
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return new Response(null, {
    status: 303,
    headers: {
      location: new URL("/admin", request.url).toString(),
      // Same lifetime as the API's token (1 day).
      "set-cookie": `${ADMIN_COOKIE}=${reply.data.data.token}; Path=/; Max-Age=86400; HttpOnly; SameSite=Lax${secure}`,
    },
  });
}

import { z } from "zod";
import { LoginBody, login } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/data";

/** { username, password } → { token }: an admin JWT valid for one day. */
export async function POST(req: Request) {
  const body = LoginBody.safeParse(await req.json().catch(() => null));
  if (!body.success) return fail(z.prettifyError(body.error));
  const token = await login(body.data);
  return token ? ok({ token }) : fail("Invalid username or password", 401);
}

import { z } from "zod";
import { isAdmin } from "@/lib/server/admin-request";
import { DemoId, fail, MessagesBody, ok, saveMessages, transcript } from "@/lib/server/data";

/** The call page records each conversation line (or a batch: { messages: [...] }). */
export async function POST(req: Request, ctx: RouteContext<"/api/v1/demos/[demoId]/messages">) {
  const id = DemoId.safeParse((await ctx.params).demoId);
  if (!id.success) return fail(z.prettifyError(id.error));
  const body = MessagesBody.safeParse(await req.json().catch(() => null));
  if (!body.success) return fail(z.prettifyError(body.error));
  return ok(await saveMessages(id.data, body.data.messages), 201);
}

/** The recorded conversation, oldest first. Admins only. */
export async function GET(req: Request, ctx: RouteContext<"/api/v1/demos/[demoId]/messages">) {
  if (!isAdmin(req)) return fail("Unauthorized", 401);
  const id = DemoId.safeParse((await ctx.params).demoId);
  if (!id.success) return fail(z.prettifyError(id.error));
  return ok(await transcript(id.data));
}

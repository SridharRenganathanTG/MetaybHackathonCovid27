import { z } from "zod";
import { isAdmin } from "@/lib/server/admin-request";
import { DemoId, fail, FeedbackBody, feedbackFor, ok, saveFeedback } from "@/lib/server/data";

/** The call page sends the prospect's end-of-call rating. Sending again replaces it. */
export async function POST(req: Request, ctx: RouteContext<"/api/v1/demos/[demoId]/feedback">) {
  const id = DemoId.safeParse((await ctx.params).demoId);
  if (!id.success) return fail(z.prettifyError(id.error));
  const body = FeedbackBody.safeParse(await req.json().catch(() => null));
  if (!body.success) return fail(z.prettifyError(body.error));
  return ok(await saveFeedback(id.data, body.data), 201);
}

/** The feedback for one demo, or 404 if they skipped it. Admins only. */
export async function GET(req: Request, ctx: RouteContext<"/api/v1/demos/[demoId]/feedback">) {
  if (!isAdmin(req)) return fail("Unauthorized", 401);
  const id = DemoId.safeParse((await ctx.params).demoId);
  if (!id.success) return fail(z.prettifyError(id.error));
  const f = await feedbackFor(id.data);
  return f ? ok(f) : fail("No feedback for this demo", 404);
}

import { z } from "zod";
import { DemoBody, DemoId, fail, ok, saveDemo } from "@/lib/server/data";

/** The call page saves who the demo is for. */
export async function PUT(req: Request, ctx: RouteContext<"/api/v1/demos/[demoId]">) {
  const id = DemoId.safeParse((await ctx.params).demoId);
  if (!id.success) return fail(z.prettifyError(id.error));
  const body = DemoBody.safeParse(await req.json().catch(() => ({})));
  if (!body.success) return fail(z.prettifyError(body.error));
  return ok(await saveDemo(id.data, body.data));
}

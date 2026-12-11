import { z } from "zod";
import { isAdmin } from "@/lib/server/admin-request";
import { DemoId, fail, feedbackFor, ok, transcript } from "@/lib/server/data";
import { analyse, buildReport } from "@/lib/server/report";

/** Demo analytics report. Admins only. ?analyse=0 skips the LLM pass (fast, heuristics only). */
export async function GET(req: Request, ctx: RouteContext<"/api/v1/demos/[demoId]/report">) {
  if (!isAdmin(req)) return fail("Unauthorized", 401);
  const id = DemoId.safeParse((await ctx.params).demoId);
  if (!id.success) return fail(z.prettifyError(id.error));
  const [rows, feedback] = await Promise.all([transcript(id.data), feedbackFor(id.data)]);
  if (!rows.length) return fail("No conversation recorded for this demo", 404);
  const report = { ...buildReport(id.data, rows), feedback };
  // ponytail: recomputed (and re-analysed by the LLM) on every request; store it per demo if this gets hit often.
  return ok(new URL(req.url).searchParams.get("analyse") === "0" ? report : await analyse(report, rows));
}

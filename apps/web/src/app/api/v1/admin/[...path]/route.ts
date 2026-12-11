import { isAdmin } from "@/lib/server/admin-request";
import { adminRead, fail, ok } from "@/lib/server/data";

/** GET /api/v1/admin/clients | bookings | demos | demos/<id>, with the admin JWT. */
export async function GET(req: Request, ctx: RouteContext<"/api/v1/admin/[...path]">) {
  if (!isAdmin(req)) return fail("Unauthorized", 401);
  const data = await adminRead((await ctx.params).path.join("/"));
  if (data === undefined) return fail("Not found", 404);
  return data === null ? fail("Demo not found", 404) : ok(data);
}

import { isAdmin } from "@/lib/server/admin-request";
import { AdminFilters, adminRead, fail, ok } from "@/lib/server/data";

/**
 * GET /api/v1/admin/clients | bookings | demos | demos/<id> | feedback | products, with the admin JWT.
 * Lists take ?q=&from=YYYY-MM-DD&to=&product=&mode=solo|assisted&rating=1-5.
 */
export async function GET(req: Request, ctx: RouteContext<"/api/v1/admin/[...path]">) {
  if (!isAdmin(req)) return fail("Unauthorized", 401);
  const filters = AdminFilters.parse(Object.fromEntries(new URL(req.url).searchParams));
  const data = await adminRead((await ctx.params).path.join("/"), filters);
  if (data === undefined) return fail("Not found", 404);
  return data === null ? fail("Demo not found", 404) : ok(data);
}

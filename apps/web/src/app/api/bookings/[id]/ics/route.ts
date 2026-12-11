import { mem, toIcs } from "@/lib/demo/scheduling";

/** "Add to calendar": a standard .ics invite with the demo link (and the owner's join link). */
export async function GET(req: Request, ctx: RouteContext<"/api/bookings/[id]/ics">) {
  const { id } = await ctx.params;
  const b = mem.bookings.get(id);
  if (!b) return new Response("Booking not found", { status: 404 });
  return new Response(toIcs(b, new URL(req.url).origin), {
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      "content-disposition": `attachment; filename="metamate-demo-${id}.ics"`,
    },
  });
}

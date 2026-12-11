import { mem } from "@/lib/demo/scheduling";

export async function GET(_req: Request, ctx: RouteContext<"/api/bookings/[id]">) {
  const { id } = await ctx.params;
  const b = mem.bookings.get(id);
  return b ? Response.json(b) : Response.json({ error: "Booking not found" }, { status: 404 });
}

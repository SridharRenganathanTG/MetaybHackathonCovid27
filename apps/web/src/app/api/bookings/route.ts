import { z } from "zod";
import { agentHeaders } from "@/lib/access";
import { nameFromUrl, normalizeUrl } from "@/lib/demo/url";
import { assignOwner, briefFor, freeOwners, mem, upcomingSlots, type Booking } from "@/lib/demo/scheduling";
import { departments, type Department } from "@/lib/demo/types";

/**
 * GET /api/bookings?department=sales → every slot with its status: free, booked (a demo is already there) or
 * busy (nobody from that team is free). GET /api/bookings?view=list → all booked demos, soonest first.
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  if (params.get("view") === "list") {
    return Response.json([...mem.bookings.values()].sort((a, b) => a.start - b.start));
  }
  const department = params.get("department") as Department | null;
  const team = department && departments.includes(department) ? department : null;
  const slots = upcomingSlots().map((start) => {
    const taken = [...mem.bookings.values()].filter((b) => b.start === start);
    if (!team) return { start, status: taken.length ? "booked" : "free", free: null, taken: taken.length };
    const free = freeOwners(team, start).map((p) => p.name);
    const status = free.length ? "free" : taken.some((b) => b.department === team) ? "booked" : "busy";
    return { start, status, free, taken: taken.filter((b) => b.department === team).length };
  });
  return Response.json(slots);
}

const bodySchema = z.object({
  name: z.string().trim().min(1).max(60),
  email: z.email().max(120),
  company: z.string().trim().max(80).default(""),
  productUrl: z.string().max(300).default(""),
  goal: z.string().trim().max(300).default(""),
  mode: z.enum(["solo", "assisted"]),
  department: z.enum(departments as [string, ...string[]]).optional(),
  start: z.number(),
});

/** Book a demo: check the slot, assign an owner if a person should join, pre-write their brief. */
export async function POST(req: Request) {
  const body = bodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: z.prettifyError(body.error) }, { status: 400 });
  const d = body.data;
  if (!upcomingSlots().includes(d.start))
    return Response.json({ error: "That time is no longer available." }, { status: 409 });

  const origin = new URL(req.url).origin;
  const productUrl = (d.productUrl && normalizeUrl(d.productUrl)) || `${origin}/stockpilot/dashboard`;
  const department = d.mode === "assisted" ? ((d.department ?? "sales") as Department) : undefined;
  const owner = department ? assignOwner(department, d.start) : undefined;
  if (department && !owner)
    return Response.json({ error: "Nobody from that team is free then. Pick another time." }, { status: 409 });

  const id = crypto.randomUUID().slice(0, 8);
  const booking: Booking = {
    id,
    sessionId: `bk${id}`,
    name: d.name,
    email: d.email,
    company: d.company,
    productUrl,
    productName: nameFromUrl(productUrl),
    goal: d.goal,
    mode: d.mode,
    department,
    owner,
    start: d.start,
    end: d.start + 30 * 60_000,
    createdAt: Date.now(),
  };
  mem.bookings.set(id, booking);
  if (owner) {
    // The owner's brief, ready before the call. Briefs are kept by the agent (see /api/briefs/[sessionId]).
    const brief = briefFor(booking);
    mem.briefs.set(booking.sessionId, brief);
    await fetch(`${process.env.AGENT_URL ?? "http://localhost:4100"}/briefs/${booking.sessionId}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...agentHeaders() },
      body: JSON.stringify(brief),
    }).catch(() => {});
  }
  // Keep a permanent copy in the API's database; a down API doesn't fail the booking.
  await fetch(`${process.env.API_URL ?? "http://localhost:4000"}/api/v1/bookings`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(booking),
  }).catch(() => {});
  return Response.json(booking, { status: 201 });
}

// Admin pages: read admin data when the mm_admin cookie holds a valid admin token. Server only.
import { cookies } from "next/headers";
import { io } from "next/cache";
import { notFound } from "next/navigation";
import { z } from "zod";
import { agentHeaders } from "@/lib/access";
import { ADMIN_COOKIE } from "@/lib/server/admin-request";
import { verifyJwt } from "@/lib/server/auth";
import { type AdminFilters, adminRead } from "@/lib/server/data";

export { ADMIN_COOKIE };

const text = z.string().nullish();
const time = z.string().nullish(); // ISO timestamps, shown as they come

export const Client = z.object({
  email: z.string(),
  name: text,
  company: text,
  demos: z.coerce.number(),
  bookings: z.coerce.number(),
  firstSeen: time,
  lastSeen: time,
});

export const Booking = z.object({
  id: z.string(),
  sessionId: z.string(),
  name: text,
  email: text,
  company: text,
  productUrl: text,
  productName: text,
  goal: text,
  mode: text,
  department: text,
  ownerName: text,
  start: time,
  end: time,
  createdAt: time,
});

export const Demo = z.object({
  id: z.string(),
  name: text,
  email: text,
  company: text,
  productUrl: text,
  productName: text,
  createdAt: time,
  messages: z.coerce.number(),
  lastMessageAt: time,
  rating: z.number().nullish(),
});

export const Feedback = z.object({
  rating: z.number(),
  tags: z.array(z.string()),
  comment: z.string(),
  at: z.string(),
});

export const FeedbackList = z.object({
  summary: z.object({
    responses: z.number(),
    demos: z.number(),
    responseRate: z.number(),
    average: z.number().nullable(),
    ratings: z.array(z.number()).length(5),
    tags: z.array(z.object({ tag: z.string(), count: z.number(), good: z.boolean() })),
  }),
  rows: z.array(
    Feedback.extend({ demoId: z.string(), name: text, email: text, company: text, productName: text }),
  ),
});

export const Message = z.object({
  id: z.union([z.string(), z.number()]),
  speaker: z.enum(["prospect", "agent", "human", "system"]),
  name: text,
  kind: z.enum(["message", "handoff", "human_joined", "session_ended"]),
  text: z.string(),
  meta: z.record(z.string(), z.unknown()).nullish(),
  at: z.string(),
});

export const DemoDetail = z.object({
  demo: Demo.omit({ messages: true, lastMessageAt: true, rating: true }).nullable(),
  booking: Booking.nullable(),
  messages: z.array(Message),
  feedback: Feedback.nullable(),
});

/**
 * Read an admin path (see adminRead) and validate it with the schema. null = not logged in (no cookie, or the
 * token expired). A missing demo shows the not-found page.
 */
export async function adminFetch<T extends z.ZodType>(path: string, schema: T, filters?: AdminFilters): Promise<z.infer<T> | null> {
  const token = (await cookies()).get(ADMIN_COOKIE)?.value;
  await io(); // the expiry check reads the clock: request time, not prerender
  if (!verifyJwt(token)) return null;
  const raw = await adminRead(path, filters);
  if (raw == null) notFound();
  // Through JSON, so dates become ISO strings exactly as the /api/v1/admin routes send them.
  return schema.parse(JSON.parse(JSON.stringify(raw)));
}

/** Times as the rest of the app shows them: India time. */
export const ist = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })
    : "—";

const Slot = z.object({ start: z.string(), end: z.string() });
export const Availability = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(false) }),
  z.object({ enabled: z.literal(true), calendar: z.string(), timeZone: z.string(), busy: z.array(Slot) }),
]);

/**
 * The team calendar's busy times, from the agent (it holds the Google Calendar credentials).
 * { enabled: false } = calendar not set up on the agent; { error } = why the busy times couldn't be read.
 */
export async function teamAvailability(from: Date, to: Date): Promise<z.infer<typeof Availability> | { error: string }> {
  const agent = process.env.AGENT_URL ?? "http://localhost:4100";
  const url = `${agent}/availability?${new URLSearchParams({ from: from.toISOString(), to: to.toISOString() })}`;
  let res: Response;
  try {
    res = await fetch(url, { headers: agentHeaders(), cache: "no-store", signal: AbortSignal.timeout(8000) });
  } catch (e) {
    const timedOut = e instanceof Error && e.name === "TimeoutError";
    return { error: timedOut ? `the agent at ${agent} took over 8 s to answer` : `the agent isn't running at ${agent}` };
  }
  const body: unknown = await res.json().catch(() => null);
  if (res.status === 404) return { error: `the agent at ${agent} has no /availability endpoint yet: redeploy the agent` };
  if (!res.ok) {
    const why = z.object({ error: z.string() }).safeParse(body);
    return { error: `the agent answered ${res.status}${why.success ? `: ${why.data.error}` : ""}` };
  }
  const parsed = Availability.safeParse(body);
  return parsed.success ? parsed.data : { error: "the agent's answer wasn't in the expected shape" };
}

// Admin pages: fetch the API with the admin token from the mm_admin cookie. Server only.
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { z } from "zod";

export const API_URL = process.env.API_URL ?? "http://localhost:4000";
export const ADMIN_COOKIE = "mm_admin";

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
});

export const Message = z.object({
  id: z.union([z.string(), z.number()]),
  speaker: z.enum(["prospect", "agent", "human", "system"]),
  name: text,
  kind: z.enum(["message", "handoff", "human_joined", "session_ended"]),
  text: z.string(),
  at: z.string(),
});

export const DemoDetail = z.object({
  demo: Demo.omit({ messages: true, lastMessageAt: true }).nullable(),
  booking: Booking.nullable(),
  messages: z.array(Message),
});

const Envelope = z.object({ success: z.literal(true), data: z.unknown() });

/**
 * GET an admin API path and validate `data` with the schema. null = not logged in (no cookie, or the
 * token expired and the API answered 401). A 404 shows the not-found page; other failures throw.
 */
export async function adminFetch<T extends z.ZodType>(path: string, schema: T): Promise<z.infer<T> | null> {
  const token = (await cookies()).get(ADMIN_COOKIE)?.value;
  if (!token) return null;
  const res = await fetch(`${API_URL}/api/v1/admin${path}`, {
    headers: { authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (res.status === 401) return null;
  if (res.status === 404) notFound();
  const body = Envelope.safeParse(await res.json().catch(() => null));
  const data = schema.safeParse(body.data?.data);
  if (!res.ok || !data.success) throw new Error(`API ${path} failed (${res.status})`);
  return data.data;
}

/** Times as the rest of the app shows them: India time. */
export const ist = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })
    : "—";

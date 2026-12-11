// Demos, conversations and bookings in Postgres, plus the admin reads. Server only.
import { asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import { bookings, demoMessages, demos, messageKind, speaker } from "./db/schema";

// Demo id = the agent session id the call page already uses.
export const DemoId = z.string().regex(/^[\w-]{1,100}$/, "Bad demo id");

const str = (max: number) => z.string().trim().max(max).optional();

// The client behind a demo. Email may be blank (not given yet).
export const DemoBody = z.object({
  name: str(200),
  email: z.string().trim().pipe(z.union([z.literal(""), z.email()])).optional(),
  company: str(200),
  productUrl: str(2000),
  productName: str(200),
});

const Message = z.object({
  speaker: z.enum(speaker.enumValues),
  name: z.string().trim().max(200).optional(),
  kind: z.enum(messageKind.enumValues).default("message"),
  text: z.string().trim().max(10_000).default(""),
  meta: z.record(z.string(), z.unknown()).optional(),
  // When it was said. Defaults to the time it was received.
  at: z.iso.datetime({ offset: true }).optional(),
});
// One message, or a batch: { messages: [...] }.
export const MessagesBody = z.preprocess(
  (b) => (Array.isArray((b as { messages?: unknown } | null)?.messages) ? b : { messages: [b] }),
  z.object({ messages: z.array(Message).min(1).max(500) }),
);

const Ms = z.number().int().nonnegative(); // epoch ms
export const BookingBody = z.object({
  id: z.string().trim().min(1).max(100),
  sessionId: DemoId,
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().pipe(z.email()),
  company: str(200),
  productUrl: str(2000),
  productName: str(200),
  goal: str(2000),
  mode: z.enum(["solo", "assisted"]),
  department: str(200),
  owner: z.object({ name: z.string().trim().max(200), department: str(200) }).optional(),
  start: Ms,
  end: Ms,
  createdAt: Ms.optional(),
});

/** Create or update the client details for a demo. */
export async function saveDemo(id: string, d: z.infer<typeof DemoBody>) {
  const [row] = await db()
    .insert(demos)
    .values({ id, ...d })
    .onConflictDoUpdate({ target: demos.id, set: { ...d, updatedAt: new Date() } })
    .returning();
  return row;
}

export const saveMessages = (demoId: string, messages: z.infer<typeof MessagesBody>["messages"]) =>
  db()
    .insert(demoMessages)
    .values(messages.map(({ at, ...m }) => ({ ...m, demoId, ...(at && { at: new Date(at) }) })))
    .returning();

/** Save a scheduled demo. Saving the same id again is a no-op (returns null). */
export async function saveBooking(b: z.infer<typeof BookingBody>) {
  const { owner, start, end, createdAt, ...rest } = b;
  const [row] = await db()
    .insert(bookings)
    .values({ ...rest, ownerName: owner?.name, start: new Date(start), end: new Date(end), ...(createdAt && { createdAt: new Date(createdAt) }) })
    .onConflictDoNothing()
    .returning();
  return row ?? null;
}

/** The recorded conversation, oldest first. */
export const transcript = (demoId: string) =>
  db().select().from(demoMessages).where(eq(demoMessages.demoId, demoId)).orderBy(asc(demoMessages.at), asc(demoMessages.id));

/** Clients merged by email across demos and bookings, most recently seen first. */
async function clients() {
  const [d, b] = await Promise.all([db().select().from(demos), db().select().from(bookings)]);
  const rows = [
    ...d.map((r) => ({ ...r, first: r.createdAt, last: r.updatedAt, kind: "demos" as const })),
    ...b.map((r) => ({ ...r, first: r.createdAt, last: r.createdAt, kind: "bookings" as const })),
  ].sort((x, y) => +x.last - +y.last); // oldest first, so later rows win name/company

  const out = new Map<string, { email: string; name: string; company: string; demos: number; bookings: number; firstSeen: Date; lastSeen: Date }>();
  for (const r of rows) {
    const email = r.email?.trim().toLowerCase();
    if (!email) continue;
    const c = out.get(email) ?? { email, name: "", company: "", demos: 0, bookings: 0, firstSeen: r.first, lastSeen: r.last };
    c[r.kind]++;
    c.name = r.name || c.name;
    c.company = r.company || c.company;
    if (r.first < c.firstSeen) c.firstSeen = r.first;
    c.lastSeen = r.last;
    out.set(email, c);
  }
  return [...out.values()].reverse();
}

/** Every demo (with or without client details) with its message count, most recent activity first. */
async function demoList() {
  const { rows } = await db().execute(sql`
    select coalesce(d.id, m.demo_id) as id, d.name, d.email, d.company,
      d.product_url as "productUrl", d.product_name as "productName", d.created_at as "createdAt",
      coalesce(m.messages, 0)::int as messages, m.last_at as "lastMessageAt"
    from demos d
    full outer join (select demo_id, count(*) as messages, max(at) as last_at from demo_messages group by demo_id) m on m.demo_id = d.id
    order by greatest(d.updated_at, m.last_at) desc nulls last`);
  // Raw SQL returns timestamps as Postgres text; send ISO like the rest.
  const iso = (t: unknown) => (t ? new Date(t as string).toISOString() : null);
  return rows.map((r) => ({ ...r, createdAt: iso(r.createdAt), lastMessageAt: iso(r.lastMessageAt) }));
}

async function demoDetail(id: string) {
  const [[demo], [booking], messages] = await Promise.all([
    db().select().from(demos).where(eq(demos.id, id)),
    db().select().from(bookings).where(eq(bookings.sessionId, id)).orderBy(desc(bookings.createdAt)).limit(1),
    transcript(id),
  ]);
  return demo || booking || messages.length ? { demo: demo ?? null, booking: booking ?? null, messages } : null;
}

/**
 * The admin reads, by path: /clients, /bookings, /demos, /demos/<id>. undefined = no such path, null = not found.
 * Used by the /api/v1/admin routes and the /admin pages.
 */
export async function adminRead(path: string) {
  const [what, id, ...rest] = path.split("/").filter(Boolean);
  if (rest.length) return undefined;
  if (what === "clients" && !id) return clients();
  if (what === "bookings" && !id) return db().select().from(bookings).orderBy(desc(bookings.start));
  if (what === "demos" && !id) return demoList();
  if (what === "demos" && id) return DemoId.safeParse(id).success ? demoDetail(id) : null;
  return undefined;
}

/** The API's reply shape: { success: true, data } or { success: false, error }. */
export const ok = (data: unknown, status = 200) => Response.json({ success: true, data }, { status });
export const fail = (error: string, status = 400) => Response.json({ success: false, error }, { status });

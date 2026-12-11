import { Router, type RequestHandler } from "express";
import { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db/index.js";
import { adminUsers, bookings as bookingsTable, demos as demoClients } from "./db/schema.js";
import { DemoId, transcript } from "./demos.js";

const str = (max: number) => z.string().trim().max(max).optional();
const Ms = z.number().int().nonnegative(); // epoch ms

const BookingBody = z.object({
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

export const bookings = Router();

/** Save a scheduled demo. Re-posting the same id is a no-op. */
bookings.post("/", async (req, res) => {
  const body = BookingBody.safeParse(req.body);
  if (!body.success) return res.status(400).json({ success: false, error: z.prettifyError(body.error) });
  const { owner, start, end, createdAt, ...b } = body.data;
  const [row] = await db
    .insert(bookingsTable)
    .values({ ...b, ownerName: owner?.name, start: new Date(start), end: new Date(end), ...(createdAt && { createdAt: new Date(createdAt) }) })
    .onConflictDoNothing()
    .returning();
  res.status(201).json({ success: true, data: row ?? null });
});

// ── Admin ──
// ponytail: hard-coded fallback secret so dev works out of the box; set JWT_SECRET in every deployment.
const JWT_SECRET = process.env.JWT_SECRET || "metamate-dev-jwt-secret";
const TTL_S = 24 * 60 * 60;

// Passwords: "scrypt$<saltHex>$<hashHex>", 16-byte salt, 64-byte key.
const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
export const hashPassword = async (pw: string) => {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${(await scryptAsync(pw, salt, 64)).toString("hex")}`;
};
const checkPassword = async (pw: string, stored: string) => {
  const [, salt = "", hash = ""] = stored.split("$");
  const want = Buffer.from(hash, "hex");
  const got = await scryptAsync(pw, Buffer.from(salt, "hex"), 64);
  return want.length === got.length && timingSafeEqual(want, got);
};
// Compared against when the username doesn't exist, so timing doesn't reveal valid usernames.
const DUMMY_HASH = hashPassword(randomBytes(16).toString("hex"));

/** First login on an empty table creates "admin" (password ADMIN_BOOTSTRAP_PASSWORD, default "admin"). */
const seedAdmin = async () => {
  if ((await db.select({ id: adminUsers.id }).from(adminUsers).limit(1)).length) return;
  await db.insert(adminUsers).values({ username: "admin", passwordHash: await hashPassword(process.env.ADMIN_BOOTSTRAP_PASSWORD || "admin") }).onConflictDoNothing();
};

// Minimal HS256 JWT (header.payload.signature, base64url).
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const hs256 = (data: string) => createHmac("sha256", JWT_SECRET).update(data).digest();
const JwtHeader = z.object({ alg: z.literal("HS256") });
const JwtPayload = z.object({ sub: z.string(), exp: z.number() });
const signJwt = (sub: string) => {
  const iat = Math.floor(Date.now() / 1000);
  const data = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub, iat, exp: iat + TTL_S })}`;
  return `${data}.${hs256(data).toString("base64url")}`;
};
const verifyJwt = (token: string) => {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts as [string, string, string];
  const json = (x: string) => { try { return JSON.parse(Buffer.from(x, "base64url").toString()); } catch { return null; } };
  if (!JwtHeader.safeParse(json(h)).success) return null;
  const want = hs256(`${h}.${p}`), got = Buffer.from(s, "base64url");
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const payload = JwtPayload.safeParse(json(p));
  return payload.success && payload.data.exp > Date.now() / 1000 ? payload.data : null;
};

const Login = z.object({ username: z.string().trim().min(1).max(200), password: z.string().max(1000) });

export const admin = Router();

admin.post("/login", async (req, res) => {
  const body = Login.safeParse(req.body);
  if (!body.success) return res.status(400).json({ success: false, error: z.prettifyError(body.error) });
  await seedAdmin();
  const [user] = await db.select().from(adminUsers).where(eq(adminUsers.username, body.data.username));
  const ok = await checkPassword(body.data.password, user?.passwordHash ?? (await DUMMY_HASH));
  if (!user || !ok) return res.status(401).json({ success: false, error: "Invalid username or password" });
  res.json({ success: true, data: { token: signJwt(user.username) } });
});

/** Bearer JWT from /login. */
const requireAdmin: RequestHandler = (req, res, next) => {
  if (verifyJwt((req.get("authorization") ?? "").replace(/^Bearer /, ""))) return next();
  res.status(401).json({ success: false, error: "Unauthorized" });
};
admin.use(requireAdmin);

/** Clients merged by email across demos and bookings, most recently seen first. */
admin.get("/clients", async (_req, res) => {
  const [d, b] = await Promise.all([db.select().from(demoClients), db.select().from(bookingsTable)]);
  const rows = [
    ...d.map((r) => ({ ...r, first: r.createdAt, last: r.updatedAt, kind: "demos" as const })),
    ...b.map((r) => ({ ...r, first: r.createdAt, last: r.createdAt, kind: "bookings" as const })),
  ].sort((x, y) => +x.last - +y.last); // oldest first, so later rows win name/company

  const clients = new Map<string, { email: string; name: string; company: string; demos: number; bookings: number; firstSeen: Date; lastSeen: Date }>();
  for (const r of rows) {
    const email = r.email?.trim().toLowerCase();
    if (!email) continue;
    const c = clients.get(email) ?? { email, name: "", company: "", demos: 0, bookings: 0, firstSeen: r.first, lastSeen: r.last };
    c[r.kind]++;
    c.name = r.name || c.name;
    c.company = r.company || c.company;
    if (r.first < c.firstSeen) c.firstSeen = r.first;
    c.lastSeen = r.last;
    clients.set(email, c);
  }
  res.json({ success: true, data: [...clients.values()].reverse() });
});

admin.get("/bookings", async (_req, res) => {
  res.json({ success: true, data: await db.select().from(bookingsTable).orderBy(desc(bookingsTable.start)) });
});

/** Every demo (with or without client details) with its message count, most recent activity first. */
admin.get("/demos", async (_req, res) => {
  const { rows } = await db.execute(sql`
    select coalesce(d.id, m.demo_id) as id, d.name, d.email, d.company,
      d.product_url as "productUrl", d.product_name as "productName", d.created_at as "createdAt",
      coalesce(m.messages, 0)::int as messages, m.last_at as "lastMessageAt"
    from demos d
    full outer join (select demo_id, count(*) as messages, max(at) as last_at from demo_messages group by demo_id) m on m.demo_id = d.id
    order by greatest(d.updated_at, m.last_at) desc nulls last`);
  // Raw SQL returns timestamps as Postgres text; send ISO like the other routes.
  const iso = (t: unknown) => (t ? new Date(t as string).toISOString() : null);
  res.json({ success: true, data: rows.map((r) => ({ ...r, createdAt: iso(r.createdAt), lastMessageAt: iso(r.lastMessageAt) })) });
});

admin.get("/demos/:demoId", async (req, res) => {
  const demoId = DemoId.safeParse(req.params.demoId);
  if (!demoId.success) return res.status(400).json({ success: false, error: z.prettifyError(demoId.error) });
  const [[demo], [booking], messages] = await Promise.all([
    db.select().from(demoClients).where(eq(demoClients.id, demoId.data)),
    db.select().from(bookingsTable).where(eq(bookingsTable.sessionId, demoId.data)).orderBy(desc(bookingsTable.createdAt)).limit(1),
    transcript(demoId.data),
  ]);
  if (!demo && !booking && !messages.length) return res.status(404).json({ success: false, error: "Demo not found" });
  res.json({ success: true, data: { demo: demo ?? null, booking: booking ?? null, messages } });
});

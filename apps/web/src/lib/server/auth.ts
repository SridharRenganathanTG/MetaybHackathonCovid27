// Admin login: scrypt-hashed passwords in admin_users, HS256 JWT valid for one day. Server only.
import { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import { adminUsers } from "./db/schema";

// ponytail: hard-coded fallback secret so dev works out of the box; set JWT_SECRET in every deployment.
const JWT_SECRET = process.env.JWT_SECRET || "metamate-dev-jwt-secret";
export const TOKEN_TTL_S = 24 * 60 * 60;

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
let dummyHash: Promise<string> | undefined;

/** First login on an empty table creates "admin" (password ADMIN_BOOTSTRAP_PASSWORD, default "admin"). */
const seedAdmin = async () => {
  if ((await db().select({ id: adminUsers.id }).from(adminUsers).limit(1)).length) return;
  await db()
    .insert(adminUsers)
    .values({ username: "admin", passwordHash: await hashPassword(process.env.ADMIN_BOOTSTRAP_PASSWORD || "admin") })
    .onConflictDoNothing();
};

// Minimal HS256 JWT (header.payload.signature, base64url).
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const hs256 = (data: string) => createHmac("sha256", JWT_SECRET).update(data).digest();
const JwtHeader = z.object({ alg: z.literal("HS256") });
const JwtPayload = z.object({ sub: z.string(), exp: z.number() });

const signJwt = (sub: string) => {
  const iat = Math.floor(Date.now() / 1000);
  const data = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub, iat, exp: iat + TOKEN_TTL_S })}`;
  return `${data}.${hs256(data).toString("base64url")}`;
};

/** The token's payload if it is ours, untampered and unexpired; otherwise null. */
export const verifyJwt = (token: string | null | undefined) => {
  const parts = (token ?? "").split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts as [string, string, string];
  const json = (x: string) => {
    try {
      return JSON.parse(Buffer.from(x, "base64url").toString());
    } catch {
      return null;
    }
  };
  if (!JwtHeader.safeParse(json(h)).success) return null;
  const want = hs256(`${h}.${p}`);
  const got = Buffer.from(s, "base64url");
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const payload = JwtPayload.safeParse(json(p));
  return payload.success && payload.data.exp > Date.now() / 1000 ? payload.data : null;
};

export const LoginBody = z.object({ username: z.string().trim().min(1).max(200), password: z.string().min(1).max(1000) });

/** A JWT for the right username and password, otherwise null. */
export async function login({ username, password }: z.infer<typeof LoginBody>) {
  await seedAdmin();
  const [user] = await db().select().from(adminUsers).where(eq(adminUsers.username, username));
  const ok = await checkPassword(password, user?.passwordHash ?? (await (dummyHash ??= hashPassword(randomBytes(16).toString("hex")))));
  return user && ok ? signJwt(user.username) : null;
}

/** Create an admin or change its password. */
export async function setPassword(username: string, password: string) {
  const passwordHash = await hashPassword(password);
  await db().insert(adminUsers).values({ username, passwordHash }).onConflictDoUpdate({ target: adminUsers.username, set: { passwordHash } });
}

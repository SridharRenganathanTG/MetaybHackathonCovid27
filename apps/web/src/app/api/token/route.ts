import { timingSafeEqual } from "node:crypto";
import { AccessToken } from "livekit-server-sdk";
import { z } from "zod";

const querySchema = z.object({
  room: z.string().trim().min(1).max(64).regex(/^[\w-]+$/),
  name: z.string().trim().min(1).max(40),
});

const envSchema = z.object({
  LIVEKIT_API_KEY: z.string().min(1),
  LIVEKIT_API_SECRET: z.string().min(1),
  NEXT_PUBLIC_LIVEKIT_URL: z.url(),
});

/** Demo rooms (demo-<id>) carry MetaMate's screen share. */
const DEMO_ROOM = /^demo-[\w-]+$/;

/** True when the request comes from the MetaMate agent (it holds the shared service secret). */
function fromAgent(request: Request) {
  const expected = process.env.AGENT_SERVICE_SECRET;
  const given = request.headers.get("x-agent-secret");
  if (!expected || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * LiveKit tokens.
 * - The agent (service secret) may publish, and only into demo rooms.
 * - Anyone else in a demo room may only watch: nobody can publish a fake MetaMate screen.
 * - Other rooms are the team's human video call page (/call/[room]); they keep publish rights,
 *   but nobody may join as "MetaMate".
 */
export async function GET(request: Request) {
  const query = querySchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!query.success) {
    return Response.json({ error: z.prettifyError(query.error) }, { status: 400 });
  }

  const env = envSchema.safeParse(process.env);
  if (!env.success) {
    return Response.json({ error: "LiveKit is not configured" }, { status: 500 });
  }

  const { room, name } = query.data;
  const agent = fromAgent(request);
  const demoRoom = DEMO_ROOM.test(room);
  if (agent && !demoRoom) {
    return Response.json({ error: "The agent may only join demo rooms" }, { status: 403 });
  }
  if (!agent && /metamate/i.test(name)) {
    return Response.json({ error: "That name is reserved" }, { status: 403 });
  }

  const at = new AccessToken(env.data.LIVEKIT_API_KEY, env.data.LIVEKIT_API_SECRET, {
    identity: `${name}-${crypto.randomUUID().slice(0, 8)}`,
    name,
    ttl: demoRoom ? "1h" : "2h",
  });
  const canPublish = agent || !demoRoom;
  at.addGrant({ roomJoin: true, room, canPublish, canPublishData: canPublish, canSubscribe: true });

  return Response.json({
    token: await at.toJwt(),
    serverUrl: env.data.NEXT_PUBLIC_LIVEKIT_URL,
  });
}

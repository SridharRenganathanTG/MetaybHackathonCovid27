import { timingSafeEqual } from "node:crypto";
import { AccessToken, TrackSource } from "livekit-server-sdk";
import { z } from "zod";

const querySchema = z.object({
  room: z.string().trim().min(1).max(64).regex(/^[\w-]+$/),
  name: z.string().trim().min(1).max(40),
  // Phase 7 (expert handoff), both optional; see expertGrant() and prospectAudioGrant().
  expert: z.uuid().optional(),
  session: z.string().trim().min(1).max(64).regex(/^[\w-]+$/).optional(),
});

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:4100";
/** LiveKit identity prefix of an expert; the agent counts only these as a human joining (apps/agent/src/escalations.ts). */
const EXPERT_IDENTITY = "expert:";

/** Asks the agent, with the service secret, about an escalation or session; null when it does not vouch for it. */
async function askAgent(path: string, headers: Record<string, string>): Promise<Record<string, unknown> | null> {
  const secret = process.env.AGENT_SERVICE_SECRET;
  try {
    const res = await fetch(`${AGENT_URL}${path}`, { headers: { ...headers, ...(secret ? { "x-agent-secret": secret } : {}) }, cache: "no-store" });
    return res.ok ? ((await res.json()) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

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
 * - Phase 7: in a demo room, an expert with a valid escalation key may publish camera and microphone,
 *   and the session's own prospect may publish microphone only (both checked with the agent).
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
  if (!agent && (/metamate/i.test(name) || name.toLowerCase().startsWith(EXPERT_IDENTITY))) {
    return Response.json({ error: "That name is reserved" }, { status: 403 });
  }

  // Phase 7 (expert handoff): an expert holding a valid escalation key may publish camera and microphone
  // in that escalation's demo room; the prospect of a session may publish its microphone in its own room.
  if (query.data.expert || query.data.session) {
    if (!demoRoom) return Response.json({ error: "Only demo rooms have experts" }, { status: 400 });
    const key = request.headers.get(query.data.expert ? "x-expert-key" : "x-session-token") ?? "";
    const vouched = query.data.expert
      ? await askAgent(`/escalations/${query.data.expert}`, { "x-expert-key": key })
      : await askAgent(`/sessions/${query.data.session}/room`, { "x-session-token": key });
    if (!vouched || vouched.room !== room) return Response.json({ error: "Not authorised for this call" }, { status: 403 });
    const at = new AccessToken(env.data.LIVEKIT_API_KEY, env.data.LIVEKIT_API_SECRET, {
      identity: query.data.expert
        ? `${EXPERT_IDENTITY}${query.data.expert}:${crypto.randomUUID().slice(0, 8)}`
        : `prospect-${crypto.randomUUID().slice(0, 8)}`,
      name,
      ttl: "1h",
    });
    at.addGrant({
      roomJoin: true,
      room,
      canPublish: true,
      canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE], // the expert, or the session's own prospect (camera tile)
      canPublishData: false,
      canSubscribe: true,
    });
    return Response.json({ token: await at.toJwt(), serverUrl: env.data.NEXT_PUBLIC_LIVEKIT_URL });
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

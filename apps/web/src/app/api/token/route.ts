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
  const at = new AccessToken(env.data.LIVEKIT_API_KEY, env.data.LIVEKIT_API_SECRET, {
    identity: `${name}-${crypto.randomUUID().slice(0, 8)}`,
    name,
    ttl: "2h",
  });
  at.addGrant({ roomJoin: true, room, canPublish: true, canSubscribe: true });

  return Response.json({
    token: await at.toJwt(),
    serverUrl: env.data.NEXT_PUBLIC_LIVEKIT_URL,
  });
}

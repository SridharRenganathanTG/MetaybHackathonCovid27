import { z } from "zod";

/**
 * Prepares a product for a guided demo: the discovery API explores it, analyses it and builds its
 * Product Capability Graph in one call. Streamed back as NDJSON so the call page can show progress:
 *   {"type":"stage","stage":"explore","status":"started"} … {"type":"done","data":{graphId,…}} | {"type":"error",…}
 * The discovery API key stays on this server; the browser only ever talks to our own origin.
 */
// Exploring and analysing a product streams for up to about two minutes: allow it on serverless hosts (Vercel).
export const maxDuration = 300;

const DISCOVERY_API_URL = process.env.DISCOVERY_API_URL ?? "http://localhost:4000";

const bodySchema = z.object({
  url: z.string().trim().min(1).max(2048),
  displayName: z.string().trim().min(1).max(80).optional(),
  // A demo account for products behind a login. Forwarded as is; never logged or stored.
  signIn: z.object({ username: z.string().min(1).max(200), password: z.string().min(1).max(200) }).optional(),
});

export async function POST(request: Request) {
  const apiKey = process.env.DISCOVERY_API_KEY;
  if (!apiKey) return Response.json({ error: "Product discovery is not configured" }, { status: 503 });

  const body = bodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "A product URL is required" }, { status: 400 });

  try {
    const res = await fetch(`${DISCOVERY_API_URL}/api/v1/discovery/prepare?stream=1`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify(body.data),
      // If the prospect leaves, the API stops exploring.
      signal: request.signal,
    });
    if (!res.ok || !res.body) {
      // Rejected before the stream started (invalid URL, blocked destination, rate limit…): same envelope.
      const err = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
      return Response.json(
        { error: err?.error?.message ?? `Product discovery answered HTTP ${res.status}`, code: err?.error?.code },
        // 401 means our own key is wrong, which is a server problem, not the prospect's.
        { status: res.status === 401 ? 502 : res.status },
      );
    }
    return new Response(res.body, {
      status: 200,
      headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" },
    });
  } catch {
    return Response.json({ error: `Product discovery is not running at ${DISCOVERY_API_URL}.` }, { status: 502 });
  }
}

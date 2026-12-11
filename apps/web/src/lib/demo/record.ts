// Records each demo in the API (through the /api/v1 rewrite in next.config.ts). Fire-and-forget: a down API never breaks a call.
import type { Speaker } from "./types";

const send = (method: string, url: string, body: unknown) =>
  void fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    keepalive: true,
  }).catch(() => {});

const demoUrl = (sessionId: string) => `/api/v1/demos/${encodeURIComponent(sessionId)}`;

export const recordDemo = (
  sessionId: string,
  d: { name?: string; email?: string; company?: string; productUrl?: string; productName?: string },
) => send("PUT", demoUrl(sessionId), d);

export const recordLine = (
  sessionId: string,
  line: { speaker: Speaker; name?: string; text: string; at?: number; kind?: "session_ended" },
) => send("POST", `${demoUrl(sessionId)}/messages`, { ...line, at: new Date(line.at ?? Date.now()).toISOString() });

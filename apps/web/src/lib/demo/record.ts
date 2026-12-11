// Records each demo through this app's /api/v1/demos routes. Fire-and-forget: a database problem never breaks a call.
import type { Speaker } from "./types";

export type LineKind = "handoff" | "human_joined" | "session_ended";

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

export const recordFeedback = (sessionId: string, f: { rating: number; tags: string[]; comment: string; at: number }) =>
  send("POST", `${demoUrl(sessionId)}/feedback`, f);

export const recordLine = (
  sessionId: string,
  line: {
    speaker: Speaker;
    name?: string;
    text: string;
    at?: number;
    kind?: LineKind;
    // handoff: department, reason, question. human_joined: name, role. session_ended: shown.
    meta?: Record<string, unknown>;
  },
) => send("POST", `${demoUrl(sessionId)}/messages`, { ...line, at: new Date(line.at ?? Date.now()).toISOString() });

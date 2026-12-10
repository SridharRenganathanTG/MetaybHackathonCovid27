import { LiveDemoAgent } from "./live-agent";
import { MockDemoAgent } from "./mock-agent";
import type { DemoAgent } from "./types";

export type DemoTarget = {
  mode: "mock" | "live";
  /** The product's display name, e.g. "StockPilot" */
  name: string;
  /** Live only: the URL the agent's browser opens */
  url: string;
};

/**
 * Which agent and which product this page demos. Browser only.
 * - Live (the real metamate-agent) when NEXT_PUBLIC_AGENT_WS_URL is set in apps/.env.
 * - Mock (scripted) otherwise, or when the page URL has ?mock=1. Handy for UI work and as a backup on stage.
 * - Product: ?url=… on the page, else NEXT_PUBLIC_DEMO_URL, else our StockPilot at /stockpilot.
 *   Name: ?name=… , else NEXT_PUBLIC_DEMO_NAME, else taken from the URL.
 */
export function getDemoTarget(): DemoTarget {
  const params = new URLSearchParams(window.location.search);
  const live = Boolean(process.env.NEXT_PUBLIC_AGENT_WS_URL) && !params.has("mock");
  if (!live) return { mode: "mock", name: "StockPilot", url: "" };

  // Default: our own StockPilot, served by this web app (the agent runs on the same machine).
  const url =
    params.get("url") || process.env.NEXT_PUBLIC_DEMO_URL || `${window.location.origin}/stockpilot/dashboard`;
  const name = params.get("name") || process.env.NEXT_PUBLIC_DEMO_NAME || nameFromUrl(url);
  return { mode: "live", name, url };
}

/** Call inside the Start click: the live agent needs that click to play sound. */
export function createDemoAgent(sessionId: string): DemoAgent {
  const target = getDemoTarget();
  const wsBase = process.env.NEXT_PUBLIC_AGENT_WS_URL;
  if (target.mode === "mock" || !wsBase) return new MockDemoAgent();
  // Joining LiveKit is opt-in: if it fails, the agent refuses to start the session.
  const room = process.env.NEXT_PUBLIC_AGENT_JOIN_LIVEKIT === "1" ? `demo-${sessionId}` : undefined;
  return new LiveDemoAgent({ url: target.url, wsBase, room });
}

function nameFromUrl(url: string) {
  if (/stockpilot/i.test(url)) return "StockPilot";
  try {
    const u = new URL(url);
    // Prefer the first path segment (demo.playwright.dev/todomvc → "Todomvc"), else the main domain name.
    const segment = u.pathname.split("/").find(Boolean);
    const parts = u.hostname.replace(/^www\./, "").split(".");
    const word = segment ?? (parts.length > 1 ? parts.at(-2)! : parts[0]);
    if (!word || u.hostname === "localhost" || /^[\d.]+$/.test(u.hostname)) return segment ? cap(segment) : "the product";
    return cap(word);
  } catch {
    return "the product";
  }
}

function cap(word: string) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

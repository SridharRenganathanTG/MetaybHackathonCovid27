import { LiveDemoAgent, type SignIn } from "./live-agent";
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
  const live = true;
  if (!live) return { mode: "mock", name: "StockPilot", url: "" };

  // Default: our own StockPilot, served by this web app (the agent runs on the same machine).
  const url = params.get("url") || process.env.NEXT_PUBLIC_DEMO_URL || `${window.location.origin}/stockpilot/dashboard`;
  const name = params.get("name") || process.env.NEXT_PUBLIC_DEMO_NAME || nameFromUrl(url);
  return { mode: "live", name, url };
}

/**
 * Call inside the Start click: the live agent needs that click to play sound.
 * `chosen` is what the prospect typed on the start screen (a product URL), if anything.
 */
export function createDemoAgent(
  sessionId: string,
  chosen?: { url: string; name: string },
  /** A demo account for a product behind a login: passed in memory only, never put in the URL or storage. */
  signIn?: SignIn,
): DemoAgent {
  const target = chosen ? { ...getDemoTarget(), ...chosen } : getDemoTarget();
  const configured = process.env.NEXT_PUBLIC_AGENT_WS_URL;
  // On another device "localhost" is that device: use this page's own origin, which start-lan proxies to the agent.
  const remote = configured?.includes("localhost") && !["localhost", "127.0.0.1"].includes(location.hostname);
  const wsBase = remote ? `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}` : configured;
  if (target.mode === "mock" || !wsBase) return new MockDemoAgent();
  // The agent's screen comes to this page through LiveKit (room demo-<id>). Set NEXT_PUBLIC_AGENT_JOIN_LIVEKIT=0 to turn it off.
  const room = process.env.NEXT_PUBLIC_AGENT_JOIN_LIVEKIT === "0" ? undefined : roomFor(sessionId);
  // Free browsing by default: preparing the product through the discovery API first takes too long at call start.
  // Graph mode only with NEXT_PUBLIC_DEMO_GRAPH=1 or ?graph=1 on the page.
  const graph =
    process.env.NEXT_PUBLIC_DEMO_GRAPH === "1" || new URLSearchParams(window.location.search).get("graph") === "1";
  return new LiveDemoAgent({ url: target.url, name: target.name, wsBase, room, graph, signIn });
}

/** The LiveKit room shared by the prospect, MetaMate and the expert who joins. */
export function roomFor(sessionId: string) {
  return `demo-${sessionId.replace(/[^\w-]/g, "").slice(0, 50)}`;
}

/** "https://www.notion.so/" → "Notion". Used for the product's display name. */
export function nameFromUrl(url: string) {
  if (/stockpilot/i.test(url)) return "StockPilot";
  try {
    const u = new URL(url);
    // Prefer the first path segment (demo.playwright.dev/todomvc → "Todomvc"), else the main domain name.
    const segment = u.pathname.split("/").find(Boolean);
    const parts = u.hostname.replace(/^www\./, "").split(".");
    const word = segment ?? (parts.length > 1 ? parts.at(-2)! : parts[0]);
    if (!word || u.hostname === "localhost" || /^[\d.]+$/.test(u.hostname))
      return segment ? cap(segment) : "the product";
    return cap(word);
  } catch {
    return "the product";
  }
}

function cap(word: string) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** A URL the agent's browser can open: http(s) only. Adds https:// when it's missing. */
export function normalizeUrl(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!u.hostname.includes(".") && u.hostname !== "localhost") return null;
    return u.href;
  } catch {
    return null;
  }
}

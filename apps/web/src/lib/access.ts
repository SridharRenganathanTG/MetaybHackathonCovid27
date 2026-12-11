// One shared passcode for a public deployment (DEMO_PASSCODE). Unset = everything open, as in local development.
// Server only: used by proxy.ts and route handlers.
import { createHash, timingSafeEqual } from "node:crypto";

export const PASS_COOKIE = "mm_pass";
/** How the agent's server and this app's server prove they know the passcode. */
export const PASSCODE_HEADER = "x-demo-passcode";

const hash = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time string comparison. */
export const same = (given: string | null | undefined, expected: string) =>
  given != null && timingSafeEqual(hash(given), hash(expected));

/** What the unlock cookie holds: a hash of the passcode, never the passcode itself. */
export const passToken = (passcode: string) => hash(`metamate:${passcode}`).toString("hex");

/**
 * Headers for this server's calls to the agent: the service secret (AGENT_SERVICE_SECRET, which never
 * reaches the browser) and, on a public deployment, the shared passcode.
 */
export const agentHeaders = (): Record<string, string> => ({
  ...(process.env.AGENT_SERVICE_SECRET ? { "x-agent-secret": process.env.AGENT_SERVICE_SECRET } : {}),
  ...(process.env.DEMO_PASSCODE ? { [PASSCODE_HEADER]: process.env.DEMO_PASSCODE } : {}),
});

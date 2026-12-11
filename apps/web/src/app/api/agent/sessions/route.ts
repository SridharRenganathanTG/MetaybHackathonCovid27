import { agentHeaders } from "@/lib/access";

/**
 * Starts a metamate-agent session for the call page.
 * A proxy, so the browser only ever talks to our own origin (the agent server has no CORS setup).
 * It adds the agent's service secret (and the deployment passcode), which never reach the browser. The
 * agent answers with a per-session token; the page uses that token for its voice WebSocket and to end the session.
 */
const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:4100";

export async function POST(request: Request) {
  try {
    const res = await fetch(`${AGENT_URL}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...agentHeaders() },
      body: await request.text(),
    });
    const body = await res.json().catch(() => ({ error: `Agent answered HTTP ${res.status}` }));
    return Response.json(body, { status: res.status });
  } catch (err) {
    console.error("[api/agent/sessions] agent fetch failed:", err);
    return Response.json(
      { error: `MetaMate agent is not reachable at ${AGENT_URL}. Start everything with "npm run dev" in the repository root (or "npm run dev:lan").` },
      { status: 502 },
    );
  }
}

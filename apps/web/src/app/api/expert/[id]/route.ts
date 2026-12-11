/**
 * Phase 7 (expert handoff): the briefing for an expert joining a demo call.
 * The expert's join link carries the escalation key in its #fragment; the expert page sends it here as
 * x-expert-key, and the agent (with our service secret) checks it. Without a valid key there is nothing to see.
 */
const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:4100";

export async function GET(request: Request, ctx: RouteContext<"/api/expert/[id]">) {
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ error: "Bad escalation id" }, { status: 400 });
  const secret = process.env.AGENT_SERVICE_SECRET;
  try {
    const res = await fetch(`${AGENT_URL}/escalations/${id}`, {
      headers: { "x-expert-key": request.headers.get("x-expert-key") ?? "", ...(secret ? { "x-agent-secret": secret } : {}) },
      cache: "no-store",
    });
    const body = await res.json().catch(() => ({ error: `Agent answered HTTP ${res.status}` }));
    return Response.json(body, { status: res.status });
  } catch {
    return Response.json({ error: "The MetaMate agent is not reachable." }, { status: 502 });
  }
}

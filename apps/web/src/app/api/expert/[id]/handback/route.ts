/** Phase 7 (expert handoff): the expert hands the call back to MetaMate. Needs the escalation key. */
const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:4100";

export async function POST(request: Request, ctx: RouteContext<"/api/expert/[id]/handback">) {
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ error: "Bad escalation id" }, { status: 400 });
  const secret = process.env.AGENT_SERVICE_SECRET;
  try {
    const res = await fetch(`${AGENT_URL}/escalations/${id}/handback`, {
      method: "POST",
      headers: { "x-expert-key": request.headers.get("x-expert-key") ?? "", ...(secret ? { "x-agent-secret": secret } : {}) },
    });
    const body = await res.json().catch(() => ({}));
    return Response.json(body, { status: res.status });
  } catch {
    return Response.json({ error: "The MetaMate agent is not reachable." }, { status: 502 });
  }
}

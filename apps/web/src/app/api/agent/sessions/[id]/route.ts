/** Ends a metamate-agent session (closes its browser). Needs the session's own token. */
const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:4100";

export async function DELETE(request: Request, ctx: RouteContext<"/api/agent/sessions/[id]">) {
  const { id } = await ctx.params;
  if (!/^[\w-]{1,100}$/.test(id)) return Response.json({ error: "Bad session id" }, { status: 400 });
  const token = request.headers.get("x-session-token") ?? "";
  const secret = process.env.AGENT_SERVICE_SECRET;
  try {
    const res = await fetch(`${AGENT_URL}/sessions/${id}`, {
      method: "DELETE",
      headers: { "x-session-token": token, ...(secret ? { "x-agent-secret": secret } : {}) },
    });
    return new Response(null, { status: res.status });
  } catch {
    return new Response(null, { status: 502 });
  }
}

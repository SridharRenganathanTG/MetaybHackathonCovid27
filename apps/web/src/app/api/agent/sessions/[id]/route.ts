/** Ends a metamate-agent session (closes its browser). */
const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:4100";

export async function DELETE(_request: Request, ctx: RouteContext<"/api/agent/sessions/[id]">) {
  const { id } = await ctx.params;
  if (!/^[\w-]{1,100}$/.test(id)) return Response.json({ error: "Bad session id" }, { status: 400 });
  try {
    const res = await fetch(`${AGENT_URL}/sessions/${id}`, { method: "DELETE" });
    return new Response(null, { status: res.status });
  } catch {
    return new Response(null, { status: 502 });
  }
}

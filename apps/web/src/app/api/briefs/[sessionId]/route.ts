import { z } from "zod";
import { agentHeaders } from "@/lib/access";
import { toBrief, type HandoffBrief } from "@/lib/demo/brief";
import { departments } from "@/lib/demo/types";

// Briefs are kept by the agent, the one long-lived process: on Vercel each request may hit a different
// serverless instance, so this app's memory can't hold them.
const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:4100";
const agentBrief = (sessionId: string, init?: RequestInit) =>
  fetch(`${AGENT_URL}/briefs/${encodeURIComponent(sessionId)}`, {
    ...init,
    headers: { "content-type": "application/json", ...agentHeaders() },
  });

const idSchema = z.string().regex(/^[\w-]{1,64}$/);
const bodySchema = z.object({
  department: z.enum(departments as [string, ...string[]]),
  question: z.string().trim().min(1).max(500),
  reason: z.string().max(500).optional(),
  notes: z.string().max(2000).optional(),
  seen: z.array(z.string().max(80)).max(20).optional(),
  product: z.string().max(80).optional(),
  callStartedAt: z.number().optional(),
  prospectName: z.string().max(60).optional(),
  company: z.string().max(80).optional(),
});

/** The brief for the expert's invite page. */
export async function GET(_req: Request, ctx: RouteContext<"/api/briefs/[sessionId]">) {
  const { sessionId } = await ctx.params;
  if (!idSchema.safeParse(sessionId).success) return Response.json({ error: "No brief yet" }, { status: 404 });
  const res = await agentBrief(sessionId).catch(() => null);
  if (!res?.ok) return Response.json({ error: "No brief yet" }, { status: 404 });
  return Response.json((await res.json()) as HandoffBrief);
}

/** Saved by the prospect's call page when MetaMate asks for a person. */
export async function POST(req: Request, ctx: RouteContext<"/api/briefs/[sessionId]">) {
  const { sessionId } = await ctx.params;
  if (!idSchema.safeParse(sessionId).success) return Response.json({ error: "Bad session id" }, { status: 400 });
  const body = bodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: z.prettifyError(body.error) }, { status: 400 });
  const brief = toBrief(sessionId, body.data as Parameters<typeof toBrief>[1]);
  const saved = await agentBrief(sessionId, { method: "POST", body: JSON.stringify(brief) }).catch(() => null);
  if (!saved?.ok) return Response.json({ error: "Could not save the brief" }, { status: 502 });
  return Response.json(brief, { status: 201 });
}

import { z } from "zod";
import { toBrief, type HandoffBrief } from "@/lib/demo/brief";
import { departments } from "@/lib/demo/types";

// Briefs live in this server's memory for the length of the event (kept across hot reloads in dev).
const store: Map<string, HandoffBrief> = ((globalThis as { __mmBriefs?: Map<string, HandoffBrief> }).__mmBriefs ??=
  new Map());

const idSchema = z.string().regex(/^[\w-]{1,64}$/);
const bodySchema = z.object({
  department: z.enum(departments as [string, ...string[]]),
  question: z.string().trim().min(1).max(500),
  reason: z.string().max(500).optional(),
  notes: z.string().max(2000).optional(),
  seen: z.array(z.string().max(80)).max(20).optional(),
  product: z.string().max(80).optional(),
  callStartedAt: z.number().optional(),
});

/** The brief for the expert's invite page. */
export async function GET(_req: Request, ctx: RouteContext<"/api/briefs/[sessionId]">) {
  const { sessionId } = await ctx.params;
  const brief = idSchema.safeParse(sessionId).success ? store.get(sessionId) : undefined;
  return brief ? Response.json(brief) : Response.json({ error: "No brief yet" }, { status: 404 });
}

/** Saved by the prospect's call page when MetaMate asks for a person. */
export async function POST(req: Request, ctx: RouteContext<"/api/briefs/[sessionId]">) {
  const { sessionId } = await ctx.params;
  if (!idSchema.safeParse(sessionId).success) return Response.json({ error: "Bad session id" }, { status: 400 });
  const body = bodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: z.prettifyError(body.error) }, { status: 400 });
  if (store.size > 500) store.delete(store.keys().next().value!);
  const brief = toBrief(sessionId, body.data as Parameters<typeof toBrief>[1]);
  store.set(sessionId, brief);
  return Response.json(brief, { status: 201 });
}

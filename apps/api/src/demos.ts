import { Router } from "express";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db/index.js";
import { demoMessages, demos as demoClients, messageKind, speaker } from "./db/schema.js";
import { analyse, buildReport } from "./report.js";

// Demo id = the agent session id the call page already uses (same rule as apps/web's session route).
export const DemoId = z.string().regex(/^[\w-]{1,100}$/, "Bad demo id");

const Message = z.object({
  speaker: z.enum(speaker.enumValues),
  name: z.string().trim().max(200).optional(),
  kind: z.enum(messageKind.enumValues).default("message"),
  text: z.string().trim().max(10_000).default(""),
  meta: z.record(z.string(), z.unknown()).optional(),
  // When it was said. Defaults to the time the API received it.
  at: z.iso.datetime({ offset: true }).optional(),
});
// One message, or a batch: { messages: [...] }.
const RecordBody = z.preprocess((b: any) => (Array.isArray(b?.messages) ? b : { messages: [b] }), z.object({ messages: z.array(Message).min(1).max(500) }));

export const demos = Router();

const str = (max: number) => z.string().trim().max(max).optional();
// The client behind a demo. Email may be blank (not given yet).
const DemoBody = z.object({
  name: str(200),
  email: z.string().trim().pipe(z.union([z.literal(""), z.email()])).optional(),
  company: str(200),
  productUrl: str(2000),
  productName: str(200),
});

/** Create or update the client details for a demo. */
demos.put("/:demoId", async (req, res) => {
  const demoId = DemoId.safeParse(req.params.demoId);
  if (!demoId.success) return res.status(400).json({ success: false, error: z.prettifyError(demoId.error) });
  const body = DemoBody.safeParse(req.body ?? {});
  if (!body.success) return res.status(400).json({ success: false, error: z.prettifyError(body.error) });

  const [row] = await db
    .insert(demoClients)
    .values({ id: demoId.data, ...body.data })
    .onConflictDoUpdate({ target: demoClients.id, set: { ...body.data, updatedAt: new Date() } })
    .returning();
  res.json({ success: true, data: row });
});

/** Record conversation lines for a demo. */
demos.post("/:demoId/messages", async (req, res) => {
  const demoId = DemoId.safeParse(req.params.demoId);
  if (!demoId.success) return res.status(400).json({ success: false, error: z.prettifyError(demoId.error) });
  const body = RecordBody.safeParse(req.body);
  if (!body.success) return res.status(400).json({ success: false, error: z.prettifyError(body.error) });

  const rows = await db
    .insert(demoMessages)
    .values(body.data.messages.map(({ at, ...m }) => ({ ...m, demoId: demoId.data, ...(at && { at: new Date(at) }) })))
    .returning();
  res.status(201).json({ success: true, data: rows });
});

/** The recorded conversation, oldest first. */
demos.get("/:demoId/messages", async (req, res) => {
  const demoId = DemoId.safeParse(req.params.demoId);
  if (!demoId.success) return res.status(400).json({ success: false, error: z.prettifyError(demoId.error) });
  res.json({ success: true, data: await transcript(demoId.data) });
});

/** Demo analytics report. ?analyse=0 skips the LLM pass (fast, heuristics only). */
demos.get("/:demoId/report", async (req, res) => {
  const demoId = DemoId.safeParse(req.params.demoId);
  if (!demoId.success) return res.status(400).json({ success: false, error: z.prettifyError(demoId.error) });
  const rows = await transcript(demoId.data);
  if (!rows.length) return res.status(404).json({ success: false, error: "No conversation recorded for this demo" });
  const report = buildReport(demoId.data, rows);
  // ponytail: report is recomputed (and re-analysed by the LLM) on every request; store it per demo if this gets hit often.
  res.json({ success: true, data: req.query.analyse === "0" ? report : await analyse(report, rows) });
});

export const transcript = (demoId: string) => db.select().from(demoMessages).where(eq(demoMessages.demoId, demoId)).orderBy(asc(demoMessages.at), asc(demoMessages.id));

import OpenAI from "openai";
import { z } from "zod";
import type { CallReport } from "@/lib/demo/report";
import { departments, type Department, type Speaker } from "@/lib/demo/types";
import type { DemoMessage } from "./db/schema";

// The pitch's "Demo analytics": what the prospect asked, where they seemed confused, when a person had to step in.

type Row = Pick<DemoMessage, "id" | "speaker" | "name" | "kind" | "text" | "meta" | "at">;

const CONFUSED = /\b(confus\w*|don'?t (understand|get it|follow)|not sure|lost me|(i'?m|i am) lost|what do you mean|unclear|didn'?t (catch|get) that|(repeat|explain) (that|again)|say (that|it) again|huh)\b/i;
const QUESTION = /\?\s*$|^(how|what|why|when|where|which|who|can|could|does|do|is|are|will|would|should)\b/i;

const meta = (r: Row, k: string) => (typeof r.meta?.[k] === "string" ? (r.meta[k] as string) : undefined);

export function buildReport(demoId: string, rows: Row[]) {
  const prospect = rows.filter((r) => r.speaker === "prospect" && r.kind === "message");
  const first = rows[0]?.at;
  const last = rows.at(-1)?.at;
  return {
    demoId,
    startedAt: first ?? null,
    endedAt: rows.find((r) => r.kind === "session_ended")?.at ?? last ?? null,
    durationSec: first && last ? Math.round((last.getTime() - first.getTime()) / 1000) : 0,
    counts: {
      messages: rows.filter((r) => r.kind === "message").length,
      prospect: prospect.length,
      agent: rows.filter((r) => r.speaker === "agent" && r.kind === "message").length,
      human: rows.filter((r) => r.speaker === "human" && r.kind === "message").length,
      handoffs: rows.filter((r) => r.kind === "handoff").length,
    },
    questions: prospect.filter((r) => QUESTION.test(r.text.trim())).map((r) => ({ messageId: r.id, at: r.at, text: r.text })),
    confusion: prospect.filter((r) => CONFUSED.test(r.text)).map((r) => ({ messageId: r.id, at: r.at, text: r.text, reason: "Prospect said they were unsure or lost." })),
    humanStepIns: rows
      .filter((r) => r.kind === "handoff" || r.kind === "human_joined")
      .map((r) =>
        r.kind === "handoff"
          ? { type: "requested" as const, at: r.at, department: meta(r, "department"), reason: meta(r, "reason") ?? r.text, question: meta(r, "question") }
          : { type: "joined" as const, at: r.at, name: r.name, role: meta(r, "role") },
      ),
    humanMessages: rows.filter((r) => r.speaker === "human" && r.kind === "message").map((r) => ({ at: r.at, name: r.name, text: r.text })),
    summary: null as string | null,
    productFeedback: [] as string[],
    analysedBy: "heuristic" as "heuristic" | "llm",
  };
}

export type Report = ReturnType<typeof buildReport>;

// ── LLM pass: better question/confusion detection than regex, plus a summary for the product team. ──

const LlmOut = z.object({
  summary: z.string(),
  questions: z.array(z.object({ messageId: z.number().int(), text: z.string() })),
  confusion: z.array(z.object({ messageId: z.number().int(), reason: z.string() })),
  productFeedback: z.array(z.string()),
});

const llm = process.env.LLM_BASE_URL && process.env.LLM_API_KEY ? new OpenAI({ baseURL: process.env.LLM_BASE_URL, apiKey: process.env.LLM_API_KEY, timeout: 30_000, maxRetries: 1 }) : null;
// Same default as apps/agent: Nemotron is much faster with reasoning off.
const EXTRA_BODY = JSON.parse(process.env.LLM_EXTRA_BODY || (/nemotron/i.test(process.env.LLM_MODEL ?? "") ? '{"chat_template_kwargs":{"enable_thinking":false}}' : "{}"));

const PROMPT = `You analyse a recorded product demo call between an AI demo agent, a prospect, and sometimes a human colleague.
Each line is "[messageId] speaker: text". Reply with ONLY a JSON object, no prose, no code fences:
{"summary": string (3-5 sentences for the product team; refer to people by name or as "they", never guess gender),
 "questions": [{"messageId": number, "text": string}]  // every real question or request the PROSPECT made, rephrased briefly
 "confusion": [{"messageId": number, "reason": string}] // PROSPECT lines where they seemed confused, lost, repeated themselves, or the agent failed them
 "productFeedback": [string]} // short, concrete takeaways for the product team (missing features, unclear UI, pricing concerns)`;

/** Enriches the heuristic report with an LLM pass. Keeps the heuristic result if the LLM is off or fails. */
export async function analyse(report: Report, rows: Row[]): Promise<Report> {
  if (!llm || !rows.some((r) => r.speaker === "prospect")) return report;
  const transcript = rows
    .map((r) => `[${r.id}] ${r.kind === "message" ? r.speaker : `${r.speaker}/${r.kind}`}${r.name ? ` (${r.name})` : ""}: ${r.text}${r.kind === "handoff" ? ` ${JSON.stringify(r.meta)}` : ""}`)
    .join("\n")
    .slice(-60_000); // ponytail: keeps the tail of very long calls; chunk + merge if calls outgrow this
  try {
    const res = await llm.chat.completions.create({
      model: process.env.LLM_MODEL!,
      temperature: 0,
      messages: [
        { role: "system", content: PROMPT },
        { role: "user", content: transcript },
      ],
      ...EXTRA_BODY,
    });
    const raw = res.choices[0]?.message.content ?? "";
    const parsed = LlmOut.safeParse(JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)));
    if (!parsed.success) throw new Error(z.prettifyError(parsed.error));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const prospectLine = (id: number) => (byId.get(id)?.speaker === "prospect" ? byId.get(id) : undefined);
    // The model sometimes skips obvious lines, so keyword hits it missed are kept too.
    const merge = <T extends { messageId: number; at: Date }>(fromLlm: T[], heuristic: T[]) =>
      [...fromLlm, ...heuristic.filter((h) => !fromLlm.some((l) => l.messageId === h.messageId))].sort((a, b) => a.at.getTime() - b.at.getTime() || a.messageId - b.messageId);
    return {
      ...report,
      summary: parsed.data.summary,
      productFeedback: parsed.data.productFeedback,
      questions: merge(
        parsed.data.questions.flatMap((q) => {
          const r = prospectLine(q.messageId);
          return r ? [{ messageId: r.id, at: r.at, text: q.text }] : [];
        }),
        report.questions,
      ),
      confusion: merge(
        parsed.data.confusion.flatMap((c) => {
          const r = prospectLine(c.messageId);
          return r ? [{ messageId: r.id, at: r.at, text: r.text, reason: c.reason }] : [];
        }),
        report.confusion,
      ),
      analysedBy: "llm",
    };
  } catch (err) {
    console.warn(`report: LLM analysis failed, using heuristics: ${(err as Error).message}`);
    return report;
  }
}

// ── The post-call report (components/report/call-report.tsx), rebuilt from what the database recorded. ──

type Stored = {
  demo: { name?: string | null; email?: string | null; company?: string | null; productName?: string | null; productUrl?: string | null } | null;
  booking: { name?: string | null; email?: string | null; company?: string | null; productName?: string | null; productUrl?: string | null } | null;
  messages: { id: string | number; speaker: Speaker; name?: string | null; kind: string; text: string; meta?: Record<string, unknown> | null; at: string }[];
  feedback: { rating: number; tags: string[]; comment: string; at: string } | null;
};

const str = (m: Record<string, unknown> | null | undefined, k: string) => (typeof m?.[k] === "string" ? (m[k] as string) : undefined);

/** Same shape the call page saves in the browser, so the admin shows the same report. Demos recorded before handoffs were stored have no handoff or "shown". */
export function callReportFrom(sessionId: string, d: Stored): CallReport {
  const ms = (iso: string) => new Date(iso).getTime();
  const p = d.demo ?? d.booking;
  const ended = d.messages.find((m) => m.kind === "session_ended");
  const asked = d.messages.find((m) => m.kind === "handoff");
  const joined = d.messages.find((m) => m.kind === "human_joined");
  const dept = str(asked?.meta, "department");
  const startedAt = d.messages[0] ? ms(d.messages[0].at) : 0;
  const shown = ended?.meta?.shown;
  return {
    sessionId,
    product: d.demo?.productName || d.booking?.productName || "Demo",
    url: d.demo?.productUrl || d.booking?.productUrl || undefined,
    startedAt,
    endedAt: ended ? ms(ended.at) : d.messages.length ? ms(d.messages.at(-1)!.at) : startedAt,
    lines: d.messages
      .filter((m) => m.kind !== "session_ended")
      .map((m, i) => ({ id: Number(m.id) || i + 1, speaker: m.speaker, name: m.name ?? "", text: m.text, at: ms(m.at) })),
    shown: Array.isArray(shown) ? shown.filter((s): s is string => typeof s === "string") : [],
    prospect: p?.name ? { name: p.name, email: p.email ?? "", company: p.company ?? "" } : undefined,
    feedback: d.feedback ? { ...d.feedback, at: ms(d.feedback.at) } : undefined,
    // The expert can join without being asked for (invite link), like on the call page.
    handoff:
      asked || joined
        ? {
            department: departments.includes(dept as Department) ? (dept as Department) : "sales",
            question: str(asked?.meta, "question") ?? "Joined the call",
            requestedAt: ms((asked ?? joined)!.at),
            name: str(joined?.meta, "name") ?? joined?.name ?? undefined,
            joinedAt: joined ? ms(joined.at) : undefined,
          }
        : undefined,
  };
}

import { departmentLabel, type Department, type TranscriptLine } from "./types";

/** Everything the call page saves when a demo ends; the report page reads it back. */
export type CallReport = {
  sessionId: string;
  product: string;
  url?: string;
  startedAt: number;
  endedAt: number;
  lines: TranscriptLine[];
  /** What MetaMate opened or pointed at, in order. */
  shown: string[];
  /** Who asked for the demo, if they filled in the start form. */
  prospect?: { name: string; email: string; company: string };
  /** What the prospect said in the feedback popup after the call. */
  feedback?: Feedback;
  handoff?: {
    department: Department;
    question: string;
    requestedAt: number;
    name?: string;
    joinedAt?: number;
  };
};

export type Feedback = {
  /** 1 to 5 */
  rating: number;
  /** Quick picks, e.g. "Answered my questions" */
  tags: string[];
  comment: string;
  at: number;
};

export const goodTags = ["Clear walkthrough", "Answered my questions", "Talking to a person helped", "Easy to follow"];
export const badTags = ["Too slow", "Missed my question", "Hard to hear", "Wanted more detail"];

const key = (sessionId: string) => `metamate:report:${sessionId}`;
const feedbackKey = (sessionId: string) => `metamate:feedback:${sessionId}`;

/** Kept next to the report, so it shows up in the report even if it was sent before the report was saved. */
export function saveFeedback(sessionId: string, feedback: Feedback) {
  try {
    localStorage.setItem(feedbackKey(sessionId), JSON.stringify(feedback));
  } catch {
    // Storage blocked: nothing else to do.
  }
}

/** Saved in this browser (localStorage), so the report opens straight after the call, in any tab. */
export function saveReport(report: CallReport) {
  try {
    localStorage.setItem(key(report.sessionId), JSON.stringify(report));
  } catch {
    // Storage full or blocked: the report page falls back to the sample.
  }
}

export function loadReport(sessionId: string): CallReport | null {
  try {
    const raw = localStorage.getItem(key(sessionId));
    if (!raw) return null;
    const report = JSON.parse(raw) as CallReport;
    const fb = localStorage.getItem(feedbackKey(sessionId));
    return fb ? { ...report, feedback: JSON.parse(fb) as Feedback } : report;
  } catch {
    return null;
  }
}

const topicWords: [string, RegExp][] = [
  ["Pricing", /\b(pric|cost|plan|quote|budget|discount|license)/i],
  ["Integrations", /\b(integrat|sap|erp|api|tally|connect|sync|import)/i],
  ["Multi-store", /\b(stores?|branch|outlets?|locations?|warehouse)/i],
  ["Reporting", /\b(report|analytics|dashboard|insight|forecast)/i],
  ["Security", /\b(secur|privacy|complian|gdpr|access|permission)/i],
  ["Team and users", /\b(team|users?|seats?|staff|roles?)/i],
  ["Rollout", /\b(onboard|setup|set up|rollout|implement|training|trial)/i],
];

export type ReportInsights = {
  minutes: number;
  questions: TranscriptLine[];
  topics: { name: string; count: number }[];
  score: number;
  label: "Hot" | "Warm" | "Cool";
  summary: string;
  nextSteps: string[];
};

/** Simple, explainable signals from the transcript (no extra model call). */
export function analyze(r: CallReport): ReportInsights {
  const minutes = Math.max(1, Math.round((r.endedAt - r.startedAt) / 60000));
  const questions = r.lines.filter((l) => l.speaker === "prospect");
  const said = questions.map((q) => q.text).join(" ");
  const topics = topicWords
    .map(([name, re]) => ({ name, count: questions.filter((q) => re.test(q.text)).length }))
    .filter((t) => t.count > 0)
    .sort((a, b) => b.count - a.count);

  let score = 30;
  score += Math.min(questions.length, 6) * 6; // engaged: asked things
  score += Math.min(minutes, 10) * 2; // stayed
  if (r.handoff) score += 12; // wanted a person
  if (r.handoff?.joinedAt) score += 6;
  if (/\b(pric|cost|quote|enterprise|trial|contract)/i.test(said)) score += 10; // buying signals
  // What they told us afterwards
  const fb = r.feedback;
  if (fb) score += fb.rating >= 4 ? 6 : fb.rating <= 2 ? -10 : 0;
  score = Math.max(5, Math.min(98, score));
  const label = score >= 75 ? "Hot" : score >= 50 ? "Warm" : "Cool";

  const pages = [...new Set(r.shown)].slice(0, 4);
  const dept = r.handoff ? departmentLabel[r.handoff.department] : "";
  const summary =
    `The prospect watched a ${minutes}-minute live demo of ${r.product}` +
    (pages.length ? `, covering ${listJoin(pages.map((p) => p.toLowerCase()))}. ` : ". ") +
    (questions.length
      ? `They asked ${questions.length} question${questions.length > 1 ? "s" : ""}` +
        (topics.length ? `, mostly about ${listJoin(topics.slice(0, 2).map((t) => t.name.toLowerCase()))}. ` : ". ")
      : "They mostly watched without questions. ") +
    (r.handoff
      ? r.handoff.joinedAt
        ? `${r.handoff.name ?? "A teammate"} from ${dept} joined the call to answer “${r.handoff.question}”.`
        : `They asked for someone from ${dept}, but no one joined before the call ended.`
      : "No handoff was needed.") +
    (fb
      ? ` Afterwards they rated the demo ${fb.rating} out of 5${fb.tags.length ? ` (${listJoin(fb.tags.map((t) => t.toLowerCase()))})` : ""}.`
      : "");

  const nextSteps: string[] = [];
  if (r.handoff) {
    nextSteps.push(
      r.handoff.joinedAt
        ? `${r.handoff.name ?? "The expert"} to follow up on “${r.handoff.question}” within 24 hours`
        : `Call back today: they wanted ${dept} and nobody joined`,
    );
  }
  if (fb && fb.rating <= 2)
    nextSteps.push(
      `Reach out personally: they rated the demo ${fb.rating}/5${fb.comment ? ` and said “${fb.comment}”` : ""}`,
    );
  if (fb?.tags.includes("Missed my question")) nextSteps.push("Check the transcript for the question MetaMate missed");
  if (topics.some((t) => t.name === "Pricing")) nextSteps.push("Send a tailored quote and plan comparison");
  if (topics.some((t) => t.name === "Integrations"))
    nextSteps.push("Share the integration guide and book a technical call");
  if (topics.some((t) => t.name === "Multi-store")) nextSteps.push("Offer a pilot in 2–3 of their stores");
  nextSteps.push(
    label === "Cool" ? "Add to the nurture email sequence" : "Send this report and the demo recording to the prospect",
  );

  return { minutes, questions, topics, score, label, summary, nextSteps: nextSteps.slice(0, 4) };
}

function listJoin(items: string[]) {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** Shown when the report is opened without a saved call (e.g. a shared link), so the page is never empty. */
export function sampleReport(sessionId: string): CallReport {
  const t = Date.now() - 9 * 60000;
  let id = 0;
  const line = (speaker: TranscriptLine["speaker"], name: string, text: string, min: number): TranscriptLine => ({
    id: ++id,
    speaker,
    name,
    text,
    at: t + min * 60000,
  });
  return {
    sessionId,
    product: "StockPilot",
    startedAt: t,
    endedAt: t + 8 * 60000 + 40000,
    shown: ["Dashboard", "Products", "Orders", "Reports", "Plans"],
    lines: [
      line(
        "agent",
        "MetaMate",
        "Hi, I'm MetaMate. StockPilot helps you track stock and sales across all your stores from one place.",
        0,
      ),
      line("prospect", "You", "Can it show which of my stores is running low?", 1),
      line("agent", "MetaMate", "Yes. The products page flags anything below its reorder level, store by store.", 1.2),
      line("prospect", "You", "Can we create purchase orders for those items in one go?", 3),
      line("agent", "MetaMate", "One click creates an order for every low-stock item. Let me show you.", 3.2),
      line("prospect", "You", "Does it integrate with SAP?", 5),
      line("prospect", "You", "What would enterprise pricing be for 200 stores?", 6),
      line("system", "", "Bringing in sales", 6.1),
      line("system", "", "Vinayaka (Sales) joined", 6.5),
      line(
        "human",
        "Vinayaka",
        "For a chain that size we'd look at Enterprise. I'll send you a tailored quote today.",
        7,
      ),
    ],
    feedback: {
      rating: 5,
      tags: ["Answered my questions", "Talking to a person helped"],
      comment: "Loved that someone from sales joined right away.",
      at: t + 8 * 60000 + 50000,
    },
    handoff: {
      department: "sales",
      question: "What would enterprise pricing be for 200 stores?",
      requestedAt: t + 6.1 * 60000,
      name: "Vinayaka",
      joinedAt: t + 6.5 * 60000,
    },
  };
}

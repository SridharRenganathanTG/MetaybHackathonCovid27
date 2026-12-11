import assert from "node:assert/strict";
import { test } from "node:test";
import { buildReport, callReportFrom } from "./report";

test("buildReport finds questions, confusion and human step-ins", () => {
  const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s));
  const row = (id: number, speaker: "prospect" | "agent" | "human" | "system", text: string, kind: "message" | "handoff" | "human_joined" = "message", meta: Record<string, unknown> | null = null, name: string | null = null) => ({ id, speaker, text, kind, meta, name, at: at(id) });
  const r = buildReport("d1", [
    row(1, "agent", "Hi, let me show you the dashboard."),
    row(2, "prospect", "How do I add a product?"),
    row(3, "prospect", "Sorry, I don't understand where that button is"),
    row(4, "agent", "Bringing in sales", "handoff", { department: "sales", reason: "Pricing", question: "Discounts?" }),
    row(5, "human", "", "human_joined", { role: "Sales" }, "Priya"),
    row(6, "human", "We offer 20% off annual plans.", "message", null, "Priya"),
  ]);
  assert.deepEqual(r.questions.map((q) => q.messageId), [2]);
  assert.deepEqual(r.confusion.map((c) => c.messageId), [3]);
  assert.deepEqual(r.humanStepIns.map((s) => s.type), ["requested", "joined"]);
  assert.equal(r.humanStepIns[0]!.type === "requested" && r.humanStepIns[0]!.department, "sales");
  assert.equal(r.counts.human, 1);
  assert.equal(r.durationSec, 5);
});

test("callReportFrom rebuilds the post-call report from stored rows", () => {
  const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
  const r = callReportFrom("d1", {
    demo: { name: "Asha", email: "a@x.com", company: "Acme", productName: "StockPilot" },
    booking: null,
    messages: [
      { id: 1, speaker: "agent", name: "MetaMate", kind: "message", text: "Hi", at: at(0) },
      { id: 2, speaker: "prospect", name: "You", kind: "message", text: "Pricing?", at: at(10) },
      { id: 3, speaker: "system", kind: "handoff", text: "Bringing in sales", meta: { department: "sales", question: "Pricing?" }, at: at(20) },
      { id: 4, speaker: "system", kind: "human_joined", text: "Priya (Sales) joined", meta: { name: "Priya", role: "Sales" }, at: at(40) },
      { id: 5, speaker: "system", kind: "session_ended", text: "Call ended", meta: { shown: ["Dashboard", 7] }, at: at(90) },
    ],
    feedback: { rating: 4, tags: [], comment: "", at: at(95) },
  });
  assert.equal(r.endedAt - r.startedAt, 90_000);
  assert.equal(r.lines.length, 4); // session_ended is not a transcript line
  assert.deepEqual(r.shown, ["Dashboard"]);
  assert.deepEqual(r.handoff, { department: "sales", question: "Pricing?", requestedAt: Date.parse(at(20)), name: "Priya", joinedAt: Date.parse(at(40)) });
  assert.equal(r.prospect?.company, "Acme");
  assert.equal(r.feedback?.rating, 4);
});

test("callReportFrom without handoff rows (older demos)", () => {
  const r = callReportFrom("d2", { demo: null, booking: null, messages: [], feedback: null });
  assert.equal(r.handoff, undefined);
  assert.equal(r.product, "Demo");
});

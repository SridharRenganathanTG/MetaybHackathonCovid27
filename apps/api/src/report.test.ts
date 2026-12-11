import assert from "node:assert/strict";
import { test } from "node:test";
import { buildReport } from "./report.js";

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

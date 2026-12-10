import type { Department } from "./types";

/** What the teammate sees before joining. Person 4's escalation API should return this shape. */
export type HandoffBrief = {
  sessionId: string;
  member: { name: string; department: Department };
  prospect: { name: string; company: string; role: string };
  question: string;
  reason: string;
  seen: string[];
  interestedIn: string;
  callStartedAt: number;
};

/** Mock brief until GET /api/escalations/:sessionId exists. */
export function getMockBrief(sessionId: string): HandoffBrief {
  return {
    sessionId,
    member: { name: "Priya", department: "sales" },
    prospect: { name: "Arun Kumar", company: "Kaveri Retail", role: "Head of operations" },
    question: "What would enterprise pricing be for 200 stores?",
    reason: "Custom commercial terms need approval from sales.",
    seen: ["Dashboard", "Products and stock"],
    interestedIn: "Stock tracking across many stores",
    callStartedAt: Date.now() - 4 * 60 * 1000,
  };
}

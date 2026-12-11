import { departmentLabel, type Department } from "./types";

/** What the teammate sees before joining. */
export type HandoffBrief = {
  sessionId: string;
  member: { name: string; department: Department };
  prospect: { name: string; company: string; role: string };
  question: string;
  reason: string;
  seen: string[];
  interestedIn: string;
  callStartedAt: number;
  /** The product being demoed. */
  product?: string;
  /** MetaMate's own summary of the call so far, written when it escalated. */
  notes?: string;
  /** false for the made-up sample shown when no real brief exists. */
  real?: boolean;
};

/** What the call page sends when MetaMate asks for a person (POST /api/briefs/:sessionId). */
export type BriefInput = {
  department: Department;
  question: string;
  reason?: string;
  notes?: string;
  seen?: string[];
  product?: string;
  callStartedAt?: number;
  /** From the "Start a demo" form, when filled in. */
  prospectName?: string;
  company?: string;
};

/** Default first names, so the expert's name field is pre-filled for the demo. */
const defaultName: Record<Department, string> = {
  sales: "Vinayaka",
  product: "Sridhar",
  operations: "Alagar",
  business_analyst: "Sridhar",
};

export function toBrief(sessionId: string, input: BriefInput): HandoffBrief {
  return {
    sessionId,
    member: { name: defaultName[input.department], department: input.department },
    prospect: { name: input.prospectName || "the prospect", company: input.company ?? "", role: "" },
    question: input.question,
    reason: input.reason || `This needs someone from ${departmentLabel[input.department]}.`,
    seen: input.seen ?? [],
    interestedIn: "",
    callStartedAt: input.callStartedAt ?? Date.now(),
    product: input.product,
    notes: input.notes,
    real: true,
  };
}

/** Sample brief, shown when the link is opened before MetaMate has asked for anyone. */
export function getMockBrief(sessionId: string): HandoffBrief {
  return {
    sessionId,
    member: { name: "Vinayaka", department: "sales" },
    prospect: {
      name: "Arun Kumar",
      company: "Kaveri Retail",
      role: "Head of operations",
    },
    question: "What would enterprise pricing be for 200 stores?",
    reason: "Custom commercial terms need approval from sales.",
    seen: ["Dashboard", "Products and stock"],
    interestedIn: "Stock tracking across many stores",
    callStartedAt: Date.now() - 4 * 60 * 1000,
    product: "StockPilot",
    real: false,
  };
}

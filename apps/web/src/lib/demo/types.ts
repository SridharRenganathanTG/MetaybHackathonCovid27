/**
 * Frontend view of a demo session.
 * BrowserAction and Department match the team contracts (contracts/agent.ts, contracts/browser.ts).
 */

export type BrowserAction =
  | { type: "navigate"; target: string }
  | { type: "click"; target: string }
  | { type: "fill"; target: string; value: string }
  | { type: "wait"; duration: number };

export type Department = "sales" | "product" | "operations" | "business_analyst";

export const departmentLabel: Record<Department, string> = {
  sales: "Sales",
  product: "Product",
  operations: "Operations",
  business_analyst: "Business analysis",
};

/** Everything the call page reacts to, in the order it happens. */
export type DemoEvent =
  | { type: "agent.thinking" }
  | { type: "agent.action"; action: BrowserAction; label: string }
  | { type: "agent.message"; text: string }
  | { type: "topic.shown"; topic: string }
  | { type: "handoff.requested"; department: Department; reason: string; question: string }
  | { type: "human.joined"; name: string; role: string }
  | { type: "human.message"; name: string; text: string }
  | { type: "session.ended" };

/**
 * The call page only talks to this interface.
 * Today it's the mock agent; later swap in an adapter that calls the real API (Person 2 + Person 4).
 */
export interface DemoAgent {
  /** Start the session. Returns a cleanup function. */
  connect(onEvent: (event: DemoEvent) => void): () => void;
  /** The prospect asked something, by voice or text. */
  ask(text: string): void;
  end(): void;
}

export type Speaker = "agent" | "prospect" | "human" | "system";

export type TranscriptLine = {
  id: number;
  speaker: Speaker;
  name: string;
  text: string;
  at: number;
};

export type AgentStatus = "connecting" | "idle" | "thinking" | "acting" | "speaking" | "ended";

export type Handoff = {
  status: "requested" | "joined";
  department: Department;
  reason: string;
  question: string;
  name?: string;
  role?: string;
};

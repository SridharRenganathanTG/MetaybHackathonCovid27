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

export const departments: Department[] = ["sales", "product", "operations", "business_analyst"];

/** Everything the call page reacts to, in the order it happens. */
export type DemoEvent =
  | { type: "agent.thinking" }
  | { type: "agent.action"; action: BrowserAction; label: string }
  /** verified: narration of a demo step whose on-screen check passed (graph mode). */
  | { type: "agent.message"; text: string; verified?: boolean }
  /** The agent finished its turn. */
  | { type: "agent.done" }
  /** MetaMate's voice started or stopped playing (live agent only). */
  | { type: "agent.audio"; playing: boolean }
  | { type: "agent.error"; message: string }
  | { type: "topic.shown"; topic: string }
  /** A new picture of the agent's browser, base64 JPEG (live agent only, fallback when LiveKit is off). */
  | { type: "screen.frame"; data: string }
  /** The agent's browser as LiveKit video (its screen share). null when it stops. */
  /** `by`: a teammate's name when they share their own screen instead of MetaMate's browser. */
  | { type: "screen.video"; stream: MediaStream | null; by?: string }
  /** What the prospect is saying right now, before they finish (live agent only). */
  | { type: "prospect.hearing"; text: string }
  /** The prospect finished speaking (live agent only). at: when they started, for speaking order. */
  | { type: "prospect.said"; text: string; at?: number }
  /** Graph mode: the discovery API is preparing the product (explore → analyze → graph). */
  | { type: "prep.stage"; stage: PrepStage; status: "started" | "completed"; ms?: number }
  /** Graph mode: the product is prepared; the summary comes from the discovery API, not the model. */
  | { type: "prep.ready"; product: PreparedProduct }
  | { type: "prep.failed"; message: string; stage?: string }
  /** Graph mode: MetaMate planned a demo from the capability graph. */
  | { type: "workflow.planned"; workflow: WorkflowView }
  | { type: "workflow.step"; workflowId: string; stepId: string; sequence: number; stepType: string; status: StepStatus; capabilityName: string | null; detail?: string }
  | { type: "workflow.finished"; workflowId: string; outcome: string; verified: string[]; failed: string[]; skipped: string[]; escalations: number; ms: number }
  | { type: "handoff.requested"; department: Department; reason: string; question: string; briefing?: string; escalationId?: string }
  /** Where the team invite for the requested colleague stands (sent by the agent as it happens). */
  | { type: "handoff.invite"; invite: HandoffInvite; escalationId?: string }
  /** Live: reported by the agent from LiveKit's own join event for an escalation's expert identity. */
  | { type: "human.joined"; name: string; role: string }
  /** Phase 7: the expert handed the call back to MetaMate, or left the room. */
  | { type: "human.left"; name: string; why: "left" | "handed_back" }
  /** The expert's camera, from LiveKit (null when it stops). */
  | { type: "human.video"; stream: MediaStream | null }
  /** The expert is speaking in the call (LiveKit active speakers). */
  | { type: "human.speaking"; speaking: boolean }
  /** at: when they started speaking (live: transcribed from the call), for speaking order. */
  | { type: "human.message"; name: string; text: string; at?: number }
  | { type: "session.ended" };

/**
 * The call page only talks to this interface.
 * "mock" is scripted (browser speech on the page); "live" is the real metamate-agent (its own voice and screen).
 */
export interface DemoAgent {
  readonly kind: "mock" | "live";
  /** Start the session. Returns a cleanup function. */
  connect(onEvent: (event: DemoEvent) => void): () => void;
  /** The prospect asked something, by voice or text. */
  ask(text: string): void;
  end(): void;
  /** Live only: stream the prospect's mic to the agent. */
  setMic?(on: boolean): Promise<void>;
  /** Live only: mute MetaMate's voice on this page. */
  setMuted?(muted: boolean): void;
  /** Live only, with an expert on the call: let them hear the prospect. */
  setCallMic?(on: boolean): Promise<void>;
  /** Live only: publish the prospect's camera to the call. Returns the self-view stream. */
  setCamera?(on: boolean): Promise<MediaStream | null>;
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

export type PrepStage = "explore" | "analyze" | "graph";

/** What the discovery API learned about the product (all fields come from the API). */
export type PreparedProduct = {
  graphId: string;
  name: string;
  category: string | null;
  businessPurpose: string | null;
  demoReady: string[];
  needsAssistance: string[];
  pages: number;
  totalMs: number;
};

/** Matches the agent's executor (apps/agent/src/executor.ts). "passed" means the page check passed. */
export type StepStatus = "started" | "passed" | "failed" | "skipped";

export type WorkflowView = {
  workflowId: string;
  requirement: string;
  objectives: { text: string; coverage: string }[];
  steps: number;
  browserSteps: number;
  escalations: number;
};

/** One capability in the current demo, as the agenda shows it. */
export type DemoItem = {
  name: string;
  status: "pending" | "active" | "verified" | "failed" | "skipped" | "escalated";
};

export type Handoff = {
  /** "requested": MetaMate asked for a colleague. "joined" only when the collaboration service confirms it. */
  status: "requested" | "joined";
  department: Department;
  reason: string;
  question: string;
  name?: string;
  role?: string;
  invite?: HandoffInvite;
};

/** The team invite: sending, sent (by calendar or email, to how many), failed or not sent (with why). */
export type HandoffInvite = {
  status: "sending" | "sent" | "failed" | "skipped";
  via?: "calendar" | "email";
  recipients?: number;
  reason?: string;
};

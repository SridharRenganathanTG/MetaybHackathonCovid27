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
  | { type: "agent.message"; text: string }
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
  | {
      type: "handoff.requested";
      department: Department;
      reason: string;
      question: string;
      briefing?: string;
    }
  | { type: "human.joined"; name: string; role: string }
  /** The expert's camera (live only); null when it turns off. */
  | { type: "human.video"; stream: MediaStream | null }
  | { type: "human.speaking"; speaking: boolean }
  | { type: "human.left" }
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

export type Handoff = {
  status: "requested" | "joined";
  department: Department;
  reason: string;
  question: string;
  name?: string;
  role?: string;
};

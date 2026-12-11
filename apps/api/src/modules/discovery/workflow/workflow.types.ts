import type { LocatorCandidate } from "../discovery.types.js";
import type { DemoReadiness, GraphEvidence } from "../graph/product-graph.types.js";
import type { UsageReport } from "../intelligence/ai/ai-client.js";
import type { ActionType, RiskLevel } from "../intelligence/semantic.schemas.js";

/**
 * Demonstration workflow (Phase 5): a plan compiled deterministically from a
 * product graph. The AI only interprets the requirement and selects/orders
 * capabilities from the graph; every executable step is copied from a
 * navigation path the explorer actually executed. Nothing here is executed by
 * the server.
 */

export const COVERAGE_CLASSES = [
  "SUPPORTED_FOR_DEMO",
  "OBSERVED_NOT_VERIFIED",
  "REQUIRES_VALIDATION",
  "REQUIRES_AUTHENTICATION",
  "REQUIRES_HUMAN_ASSISTANCE",
  "NOT_DISCOVERED"
] as const;
export type CoverageClass = (typeof COVERAGE_CLASSES)[number];

export const STEP_TYPES = [
  "OPEN_START_URL",
  "NAVIGATE",
  "SAFE_INTERACTION",
  "ASSERT_STATE",
  "EXPLAIN_CAPABILITY",
  "REQUEST_HUMAN_ASSISTANCE",
  "COMPLETE"
] as const;
export type StepType = (typeof STEP_TYPES)[number];

/** Step types that drive the browser. Only demo-ready capabilities may produce them. */
export const BROWSER_STEP_TYPES: ReadonlySet<StepType> = new Set(["OPEN_START_URL", "NAVIGATE", "SAFE_INTERACTION", "ASSERT_STATE"]);

export type EscalationReason =
  | "RESTRICTED_FUNCTIONALITY"
  | "INSUFFICIENT_EVIDENCE"
  | "AUTHENTICATION_REQUIRED"
  | "BUSINESS_QUESTION"
  | "STATE_CHANGING_ACTION";

export type ExpertiseCategory = "SOLUTIONS_ENGINEER" | "PRODUCT_SPECIALIST" | "ACCOUNT_ADMINISTRATOR";

export interface FailurePolicy {
  /**
   * RETRY_THEN_RESET: retry, then reload the start URL and replay this
   *   capability's path once, then skip the capability.
   * SKIP_CAPABILITY:  skip the remaining steps of this capability.
   * ABORT:            stop the workflow.
   * CONTINUE:         non-browser step; nothing to recover.
   */
  onFailure: "RETRY_THEN_RESET" | "SKIP_CAPABILITY" | "ABORT" | "CONTINUE";
  maxRetries: number;
}

export interface StepStateRef {
  nodeId: string;
  /** Path pattern (no query string, ids replaced by ":id"). */
  path: string;
  title: string;
  /**
   * Recorded headings of the state (level markers removed, at most 3). Many applications share one title
   * across screens, so executors must also check these before treating the state as reached.
   */
  headings: string[];
  /** Elements observed in the state with a role locator, for visibility checks (at most 3). */
  elements: { role: string; name: string }[];
}

export interface WorkflowStep {
  stepId: string;
  sequence: number;
  type: StepType;
  /** True for steps that drive the browser (see BROWSER_STEP_TYPES). */
  executable: boolean;
  capabilityNodeId: string | null;
  capabilityName: string | null;
  expectedSourceState: StepStateRef | null;
  expectedTargetState: StepStateRef | null;
  /** The approved graph reference this step replays. */
  reference: {
    kind: "start_url" | "navigation_edge" | "interaction_edge" | "state" | "capability" | "escalation" | "none";
    edgeId: string | null;
    interactionId: string | null;
  };
  /**
   * How the explorer executed the step during discovery; the executor must
   * reuse exactly this method. url_navigation = load `url` (the link was
   * observed but not clicked); element_click = click `locators[0..]`.
   */
  executionMethod: "url_navigation" | "element_click" | null;
  /** Destination URL (no query string) for url_navigation steps. */
  url: string | null;
  interactionAction: "expand" | "switch_tab" | null;
  /** Element the step goes through; for url_navigation steps for reference only. */
  element: { nodeId: string; label: string; elementType: string | null } | null;
  locators: LocatorCandidate[];
  evidenceIds: string[];
  risk: RiskLevel | null;
  timeoutMs: number;
  expectedOutcome: string;
  failurePolicy: FailurePolicy;
  /** EXPLAIN_CAPABILITY: graph-sourced talking points (no AI-generated product claims). */
  narration?: { name: string; description: string; businessPurpose: string; entities: string[]; highlightElementNodeIds: string[] };
  escalationId?: string;
}

export interface InterpretedObjective {
  objectiveId: string;
  /** The model's restatement of this part of the requirement (cleaned, untrusted). */
  text: string;
  capabilityNodeIds: string[];
  coverage: CoverageClass;
  /** Some, but not all, matched capabilities are demonstrable. */
  partial: boolean;
  requestsStateChange: boolean;
  explanation: string;
  evidenceIds: string[];
  uncertainties: string[];
}

export interface SelectedCapability {
  nodeId: string;
  capabilityId: string;
  name: string;
  moduleName: string;
  action: ActionType;
  risk: RiskLevel;
  readiness: DemoReadiness;
  objectiveIds: string[];
  /** Position in the presentation order (1-based); null when not shown in the browser. */
  presentationOrder: number | null;
  demonstrated: boolean;
}

export interface HumanAssistanceRequest {
  escalationId: string;
  status: "pending";
  requirement: string;
  objectiveId: string | null;
  objective: string | null;
  capability: { nodeId: string; name: string; readiness: DemoReadiness; risk: RiskLevel; action: ActionType } | null;
  reason: EscalationReason;
  explanation: string;
  question: string | null;
  evidence: GraphEvidence[];
  suggestedExpertise: ExpertiseCategory;
  context: {
    graphId: string;
    workflowId: string;
    productName: string;
    /** Workflow step that pauses for this request (REQUEST_HUMAN_ASSISTANCE). */
    stepId: string | null;
    /** Last demonstrated capability before the request, if any. */
    afterCapabilityNodeId: string | null;
    expectedStateNodeId: string | null;
  };
}

export type WorkflowWarningCode =
  | "UNKNOWN_CAPABILITY_REFERENCES"
  | "PROMPT_INJECTION_SUSPECTED"
  | "AI_OUTPUT_FILTERED"
  | "NOT_DISCOVERED"
  | "CAPABILITIES_NOT_DEMONSTRABLE"
  | "WORKFLOW_LIMIT_REACHED"
  | "NO_EXECUTABLE_STEPS"
  | "GRAPH_PARTIAL";

export interface WorkflowWarning {
  code: WorkflowWarningCode;
  message: string;
  details?: Record<string, string | number | boolean | string[]>;
}

export interface WorkflowIntegrity {
  valid: boolean;
  errors: string[];
  checkedSteps: number;
}

export interface DemonstrationWorkflow {
  workflowId: string;
  graphId: string;
  requirement: string;
  createdAt: string;
  expiresAt: string;
  status: "ready" | "partial" | "escalation_only";
  objectives: InterpretedObjective[];
  selectedCapabilities: SelectedCapability[];
  coverage: Record<CoverageClass, number>;
  steps: WorkflowStep[];
  humanAssistance: HumanAssistanceRequest[];
  unresolved: Array<{ capabilityNodeId: string | null; objectiveId: string | null; reason: string }>;
  warnings: WorkflowWarning[];
  estimatedDurationMs: number;
  limits: { maxSteps: number; maxDurationMs: number; maxCapabilities: number };
  /** Redundant navigation removed: path steps reused from the current state, resets to the start URL, capabilities already on screen. */
  optimisation: { reusedPathSteps: number; resets: number; navigationSkippedAlreadyThere: number };
  aiUsage: UsageReport & { cached: boolean };
  validation: WorkflowIntegrity;
  plannerVersion: string;
}

import type { ExplorationBudget } from "../discovery.config.js";
import type { DiscoveryErrorCode } from "../discovery.errors.js";
import type { DiscoveryWarning, ElementType, EvidenceRecord, LocatorCandidate, PageCaptureEvidence } from "../discovery.types.js";

/**
 * Public response types for POST /api/v1/discovery/explore (Phase 2).
 * Every page, state, node and edge references evidence captured in this
 * session (page captures, element observations or interaction records).
 */

export type ExplorationStatus = "completed" | "partial" | "failed" | "authentication_required" | "budget_exhausted";

export type StopReason =
  | "queue_exhausted"
  | "page_budget_exhausted"
  | "time_budget_exhausted"
  | "browser_failure"
  | "cancelled";

export type TargetSkipReason =
  | "depth_limit"
  | "unsafe_target"
  | "download"
  | "sensitive_parameters"
  | "url_pattern_limit";

export interface ExplorationTarget {
  targetId: string;
  url: string;
  depth: number;
  labels: string[];
  inNavigationMenu: boolean;
  /** State on which the link was first observed; null for the starting URL. */
  discoveredFromStateId: string | null;
  sourceObservationIds: string[];
  attempts: number;
  status: "pending" | "completed" | "failed" | "skipped";
  pageId?: string;
  stateId?: string;
  /** Set when the target rendered a state already discovered under another URL. */
  duplicateOfStateId?: string;
  httpStatus?: number | null;
  errorCode?: DiscoveryErrorCode;
  errorMessage?: string;
  skipReason?: TargetSkipReason;
}

export interface ExploredPage {
  pageId: string;
  url: string;
  depth: number;
  title: string;
  httpStatus: number | null;
  sameDocumentNavigation: boolean;
  redirectChain: string[];
  stateId: string;
  pageCaptureObservationId: string;
  targetId: string;
}

export interface ExploredState {
  stateId: string;
  fingerprint: string;
  url: string;
  title: string;
  trigger: "navigation" | "interaction";
  pageId: string;
  parentStateId: string | null;
  viaInteractionId: string | null;
  headings: string[];
  summary: {
    links: number;
    buttons: number;
    inputs: number;
    selects: number;
    forms: number;
    tabs: number;
    navigationGroups: number;
    navigationTargets: number;
  };
  /** Other URLs that rendered this same state. */
  aliasUrls: string[];
  authenticationWall: boolean;
  pageCaptureObservationId: string;
  observedAt: string;
}

export type InteractionAction = "expand" | "switch_tab";

export interface InteractionRecord {
  interactionId: string;
  stateId: string;
  elementObservationId: string;
  elementType: ElementType;
  elementLabel: string;
  decision: "executed" | "blocked" | "failed";
  action: InteractionAction | null;
  /** Policy rule that blocked the interaction, or the failure reason. */
  reason: string | null;
  resultStateId: string | null;
  stateChanged: boolean;
  /** The element's ARIA state changed as expected (expanded / selected). */
  effectObserved: boolean | null;
  urlChanged: boolean;
  navigationAttemptsBlocked: number;
  mutationRequestsBlocked: number;
  observedAt: string;
}

export type GraphNodeType = "application_page" | "application_state" | "navigation_group" | "interactive_element";
export type GraphEdgeType = "NAVIGATES_TO" | "CONTAINS" | "EXPANDS_TO" | "SWITCHES_TO" | "OBSERVED_ON";

export type GraphPropertyValue = string | number | boolean | null | string[];

export interface GraphNode {
  id: string;
  type: GraphNodeType;
  label: string;
  properties: Record<string, GraphPropertyValue>;
  /** Observation, page-capture or interaction IDs supporting this node. */
  evidence: string[];
}

export interface GraphEdge {
  id: string;
  type: GraphEdgeType;
  source: string;
  target: string;
  properties: Record<string, GraphPropertyValue>;
  evidence: string[];
}

export interface ExplorationCoverage {
  pagesVisited: number;
  navigationAttempts: number;
  statesDiscovered: number;
  statesFromNavigation: number;
  statesFromInteraction: number;
  duplicateStatesDetected: number;
  targetsDiscovered: number;
  targetsCompleted: number;
  targetsFailed: number;
  targetsPending: number;
  targetsSkipped: number;
  interactionsExecuted: number;
  interactionsBlocked: number;
  interactionsFailed: number;
  maxDepthReached: number;
  /** Completed targets divided by all discovered internal targets (0..1). */
  navigationCoverage: number;
}

/**
 * Server-internal semantic snapshot of a newly discovered state (Phase 3).
 * Never part of the public exploration response: it is kept in the bounded
 * session store and compiled into AI context. Every id is an observation id
 * that is also present in the session evidence. Text is already sanitised.
 */
export interface StateSnapshot {
  stateId: string;
  pageId: string;
  url: string;
  title: string;
  trigger: ExploredState["trigger"];
  authenticationWall: boolean;
  pageCaptureObservationId: string;
  headings: Array<{ id: string; level: number; text: string }>;
  navigation: Array<{ id: string; name: string; items: Array<{ id: string; label: string }> }>;
  buttons: Array<{ id: string; label: string; kind: "toggle" | "form" | "action"; disabled: boolean }>;
  links: Array<{ id: string; label: string; url: string | null; internal: boolean | null }>;
  fields: Array<{ id: string; label: string; type: string; required: boolean; sensitive: boolean; formId: string | null; options?: string[] }>;
  forms: Array<{ id: string; name: string; method: string; fieldIds: string[]; submitIds: string[] }>;
  tables: Array<{ id: string; name: string; columns: string[]; rowCount: number }>;
  tabs: Array<{ id: string; label: string; selected: boolean }>;
  dialogs: Array<{ id: string; name: string }>;
  /** Page meta description (sanitised). */
  description: string;
  /** Descriptive text blocks outside navigation, tables and forms (sanitised). */
  prose: string[];
  /**
   * Ranked locator candidates (best first, at most 3) of the interactive
   * elements observed in this state, keyed by observation id (Phase 4). Used
   * by the product graph to resolve navigation candidates; never in responses
   * of /explore or /analyze.
   */
  locators?: Record<string, LocatorCandidate[]>;
}

export interface ExplorationResult {
  /** Present when the run signed in with a demo account first: where its login form was (never the credentials). */
  signIn?: { loginUrl: string };
  session: {
    sessionId: string;
    startUrl: string;
    status: ExplorationStatus;
    stopReason: StopReason;
    startedAt: string;
    completedAt: string;
    durationMs: number;
    budget: {
      effective: ExplorationBudget;
      serverLimits: ExplorationBudget;
      clamped: string[];
    };
  };
  pages: ExploredPage[];
  states: ExploredState[];
  targets: {
    pending: ExplorationTarget[];
    completed: ExplorationTarget[];
    failed: ExplorationTarget[];
    skipped: ExplorationTarget[];
  };
  interactions: InteractionRecord[];
  graph: { nodes: GraphNode[]; edges: GraphEdge[] };
  evidence: {
    pageCaptures: PageCaptureEvidence[];
    observations: EvidenceRecord[];
  };
  warnings: DiscoveryWarning[];
  coverage: ExplorationCoverage;
}

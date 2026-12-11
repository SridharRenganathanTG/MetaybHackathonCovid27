import type { LocatorCandidate } from "../discovery.types.js";
import type { ActionType, CapabilityStatus, RiskLevel } from "../intelligence/semantic.schemas.js";

/**
 * Product Capability Graph (Phase 4): the unified, queryable knowledge graph
 * of one analysed product. Built deterministically (no AI calls) from a
 * server-owned exploration session and one of its server-produced analyses.
 *
 * Node and edge ids are graph-scoped ("<scope>:<kind>:<local id>") so graphs
 * built from different sessions, or twice from the same session, never
 * collide. Domain types are independent of any UI library; see
 * graph-projection.ts for the React Flow projection.
 */

export const PCG_NODE_TYPES = [
  "PRODUCT",
  "MODULE",
  "CAPABILITY",
  "BUSINESS_ENTITY",
  "APPLICATION_PAGE",
  "APPLICATION_STATE",
  "UI_ELEMENT",
  "OBSERVATION",
  "INTERACTION"
] as const;
export type PcgNodeType = (typeof PCG_NODE_TYPES)[number];

export const PCG_EDGE_TYPES = [
  "CONTAINS",
  "PROVIDES",
  "OPERATES_ON",
  "AVAILABLE_ON",
  "EXPOSED_BY",
  "NAVIGATES_TO",
  "EXPANDS_TO",
  "SWITCHES_TO",
  "SUPPORTED_BY",
  "OBSERVED_ON"
] as const;
export type PcgEdgeType = (typeof PCG_EDGE_TYPES)[number];

/**
 * observed:   backed by server observations (page captures, elements, interactions).
 * inferred:   a validated AI claim (e.g. which module provides a capability).
 * structural: created by the graph builder to organise the graph; asserts nothing about the product.
 */
export type EdgeBasis = "observed" | "inferred" | "structural";

export const VERIFICATION_SCOPES = [
  "NOT_EXECUTED",
  "UI_ENTRY_VERIFIED",
  "UI_INTERACTION_VERIFIED",
  "BUSINESS_OUTCOME_VERIFIED"
] as const;
export type VerificationScope = (typeof VERIFICATION_SCOPES)[number];

export const DEMO_READINESS = [
  "READY_FOR_READ_ONLY_DEMO",
  "REQUIRES_VALIDATION",
  "REQUIRES_AUTHENTICATION",
  "REQUIRES_HUMAN_APPROVAL",
  "BLOCKED_BY_POLICY",
  "INSUFFICIENT_EVIDENCE"
] as const;
export type DemoReadiness = (typeof DEMO_READINESS)[number];

/**
 * Interaction block reasons that are safety-policy decisions. Others
 * (not_visible, disabled, already_selected, ...) only mean the explorer had
 * nothing to do; they do not restrict a capability.
 */
export const POLICY_BLOCK_REASONS: ReadonlySet<string> = new Set(["risky_label", "form_control", "unknown_action"]);

/**
 * Whether a policy-blocked element disqualifies its capability from a read-only demo. "unknown_action" means
 * exploration declined to click an unclassified control (fail-closed), not that it is risky: for a read-only
 * capability reached over executed navigation, such a control is only a restriction (it is never clicked, as
 * workflows use executed edges only). Risky labels, form controls and any mutating capability still disqualify.
 */
export function disqualifyingBlock(element: { interaction: string; policyReason?: string | null }, readOnly: boolean): boolean {
  if (element.interaction !== "blocked" || !POLICY_BLOCK_REASONS.has(element.policyReason ?? "")) return false;
  return !(readOnly && element.policyReason === "unknown_action");
}

export type PcgPropertyValue = string | number | boolean | null | string[];

export interface PcgNode {
  id: string;
  type: PcgNodeType;
  label: string;
  /** Id of the source record (state id, observation id, Phase 3 capability id, ...); null for structural nodes. */
  sourceId: string | null;
  structural: boolean;
  properties: Record<string, PcgPropertyValue>;
  evidenceIds: string[];
}

export interface PcgEdge {
  id: string;
  type: PcgEdgeType;
  source: string;
  target: string;
  basis: EdgeBasis;
  properties: Record<string, PcgPropertyValue>;
  evidenceIds: string[];
}

/** Minimal, redacted evidence retained with the graph (no values, no raw content). */
export interface GraphEvidence {
  evidenceId: string;
  kind: "page_capture" | "element" | "interaction";
  label: string;
  elementType: string | null;
  /** Graph node id of the application state the evidence was observed on. */
  stateNodeId: string | null;
  /** Path without query string; opaque segments replaced by ":id". */
  path: string | null;
  observedAt: string | null;
}

export interface StepElement {
  nodeId: string;
  label: string;
  elementType: string | null;
  /** Ranked locator candidates captured by the explorer (best first). */
  locators: LocatorCandidate[];
}

export interface NavigationStep {
  order: number;
  action: "open_start_url" | "navigate" | "expand" | "switch_tab";
  /** Graph edge traversed by this step (NAVIGATES_TO / EXPANDS_TO / SWITCHES_TO); null for the start step. */
  edgeId: string | null;
  /** Interaction record the step replays (interaction steps only). */
  interactionId?: string;
  fromStateNodeId: string | null;
  toStateNodeId: string;
  /** Destination URL (query string removed) for open/navigate steps. */
  url: string | null;
  /** The element the step goes through, when one was observed. */
  element: StepElement | null;
  /**
   * How the explorer executed this step: navigation steps were executed by
   * loading the link's URL (the link itself was not clicked); interaction
   * steps were executed by clicking the element.
   */
  executedAs: "url_navigation" | "element_click";
  evidenceIds: string[];
}

export interface NavigationCandidate {
  targetStateNodeId: string;
  steps: NavigationStep[];
}

export interface CapabilityTargetElement extends StepElement {
  /** What the explorer did with this element. */
  interaction: "executed" | "blocked" | "failed" | "not_attempted";
  policyReason: string | null;
}

export interface CapabilityProfile {
  nodeId: string;
  capabilityId: string;
  name: string;
  description: string;
  businessPurpose: string;
  action: ActionType;
  risk: RiskLevel;
  moduleNodeId: string;
  moduleName: string;
  unclassified: boolean;
  /** Phase 3 status, preserved unchanged. */
  status: CapabilityStatus;
  /** Share of the name's content words found in its evidence; a heuristic, not a probability. */
  lexicalSupport: number;
  verificationScope: VerificationScope;
  verificationEvidenceIds: string[];
  readiness: DemoReadiness;
  readinessReasons: string[];
  /** True only for READY_FOR_READ_ONLY_DEMO. */
  demoCandidate: boolean;
  pageNodeIds: string[];
  stateNodeIds: string[];
  elementNodeIds: string[];
  entityNodeIds: string[];
  evidenceIds: string[];
  navigation: { resolved: boolean; reason: string | null; candidates: NavigationCandidate[] };
  targetElements: CapabilityTargetElement[];
  restrictions: string[];
  uncertainties: string[];
}

export type GraphWarningCode =
  | "ANALYSIS_PARTIAL"
  | "EXPLORATION_INCOMPLETE"
  | "ORPHAN_CAPABILITIES"
  | "INVALID_REFERENCES_DROPPED"
  | "RELATIONSHIPS_NOT_IMPORTED"
  | "UNSUPPORTED_CAPABILITIES"
  | "UNRESOLVED_NAVIGATION"
  | "NO_DEMO_CANDIDATES"
  | "BUSINESS_OUTCOMES_NOT_VERIFIED";

export interface GraphWarning {
  code: GraphWarningCode;
  message: string;
  details?: Record<string, string | number | boolean | string[]>;
}

export interface IntegrityReport {
  valid: boolean;
  errors: string[];
  checks: {
    nodes: number;
    edges: number;
    duplicateNodeIds: number;
    duplicateEdgeIds: number;
    danglingEdges: number;
    unknownEvidence: number;
    unscopedIds: number;
    duplicateRelationships: number;
    capabilitiesWithoutProvider: number;
    unevidencedNonStructuralEdges: number;
    conflictingClassifications: number;
  };
}

export interface GraphMetrics {
  nodesByType: Partial<Record<PcgNodeType, number>>;
  edgesByType: Partial<Record<PcgEdgeType, number>>;
  edgesByBasis: Record<EdgeBasis, number>;
  capabilities: number;
  demoCandidates: number;
  byReadiness: Record<DemoReadiness, number>;
  byVerificationScope: Record<VerificationScope, number>;
  byStatus: Partial<Record<CapabilityStatus, number>>;
  unresolvedNavigation: number;
  orphanCapabilities: number;
  invalidReferencesDropped: number;
  relationshipsNotImported: number;
  duplicateRelationshipsMerged: number;
  evidenceRetained: number;
}

export interface ProductSummary {
  nodeId: string;
  name: string | null;
  displayName: string;
  category: string | null;
  businessPurpose: string | null;
  audience: string[];
  origin: string;
  entryPath: string;
}

export interface ProductGraph {
  graphId: string;
  /** Prefix of every node and edge id of this graph. */
  scope: string;
  sessionId: string;
  analysisId: string;
  status: "complete" | "partial";
  createdAt: string;
  expiresAt: string;
  product: ProductSummary;
  startStateNodeId: string | null;
  nodes: PcgNode[];
  edges: PcgEdge[];
  capabilities: CapabilityProfile[];
  evidence: GraphEvidence[];
  metrics: GraphMetrics;
  integrity: IntegrityReport;
  warnings: GraphWarning[];
}

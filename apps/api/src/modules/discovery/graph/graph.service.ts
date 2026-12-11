import { randomUUID } from "node:crypto";
import { DiscoveryError } from "../discovery.errors.js";
import type { SessionStore } from "../intelligence/session-store.js";
import type { GraphConfig } from "./graph.config.js";
import { projectGraph, type GraphProjection, type ProjectionLevel } from "./graph-projection.js";
import { GraphIdCollisionError, type ProductGraphRepository } from "./graph-repository.js";
import { buildProductGraph } from "./product-graph-builder.js";
import type { CapabilityProfile, DemoReadiness, PcgNode, ProductGraph, VerificationScope } from "./product-graph.types.js";
import type { RiskLevel } from "../intelligence/semantic.schemas.js";

export interface CapabilityFilters {
  module?: string;
  risk?: RiskLevel;
  verificationScope?: VerificationScope;
  readiness?: DemoReadiness;
}

/** Capability without locators or path detail (used in graph-level responses). */
export type CapabilitySummary = Omit<CapabilityProfile, "navigation" | "targetElements"> & {
  navigation: { resolved: boolean; reason: string | null; candidates: number; shortestPathSteps: number | null };
  targetElements: Array<{ nodeId: string; label: string; elementType: string | null; interaction: string }>;
};

/**
 * Product Capability Graph service (Phase 4). Graphs are built only from a
 * server-owned session and one of its server-produced analyses, both owned by
 * the caller; nothing in a graph comes from the request body except the
 * optional display name. Every read checks ownership.
 */
export class GraphService {
  constructor(
    private readonly deps: {
      config: GraphConfig;
      sessions: SessionStore;
      repository: ProductGraphRepository;
      now?: () => Date;
      newId?: () => string;
    }
  ) {}

  create(owner: string, request: { sessionId: string; analysisId: string; displayName?: string | undefined }) {
    const session = this.deps.sessions.get(request.sessionId, owner);
    if (!session) throw new DiscoveryError("SESSION_NOT_FOUND");
    const analysis = session.analyses.find((a) => a.analysisId === request.analysisId);
    if (!analysis) throw new DiscoveryError("ANALYSIS_NOT_FOUND");

    const graph = buildProductGraph({
      graphId: (this.deps.newId ?? randomUUID)(),
      displayName: request.displayName,
      session: { sessionId: session.sessionId, result: session.result, snapshots: session.snapshots },
      analysis,
      createdAt: (this.deps.now ?? (() => new Date()))(),
      ttlMs: this.deps.config.ttlMs,
      maxPathSteps: this.deps.config.maxPathSteps
    });
    if (!graph.integrity.valid) {
      throw new DiscoveryError("GRAPH_INTEGRITY_FAILED", { details: { errors: graph.integrity.errors.slice(0, 10) } });
    }
    try {
      this.deps.repository.put(owner, graph);
    } catch (error) {
      if (error instanceof GraphIdCollisionError) {
        throw new DiscoveryError("GRAPH_INTEGRITY_FAILED", { message: "A product graph with this id already exists; it was not overwritten." });
      }
      throw error;
    }
    return graphView(graph);
  }

  get(graphId: string, owner: string) {
    return graphView(this.load(graphId, owner));
  }

  /** The full domain graph object (internal use and tests). */
  load(graphId: string, owner: string): ProductGraph {
    const graph = this.deps.repository.get(graphId, owner);
    if (!graph) throw new DiscoveryError("GRAPH_NOT_FOUND");
    return graph;
  }

  capabilities(graphId: string, owner: string, filters: CapabilityFilters) {
    const graph = this.load(graphId, owner);
    const module = filters.module?.toLowerCase();
    const matches = graph.capabilities.filter(
      (c) =>
        (!module || c.moduleNodeId.toLowerCase() === module || c.moduleName.toLowerCase() === module) &&
        (!filters.risk || c.risk === filters.risk) &&
        (!filters.verificationScope || c.verificationScope === filters.verificationScope) &&
        (!filters.readiness || c.readiness === filters.readiness)
    );
    return { graphId: graph.graphId, filters, total: matches.length, capabilities: matches.map(summarise) };
  }

  /** Full detail of one capability: evidence, states, navigation candidates (with ranked locators) and restrictions. */
  capability(graphId: string, owner: string, capabilityId: string) {
    const graph = this.load(graphId, owner);
    const capability = graph.capabilities.find((c) => c.nodeId === capabilityId || c.capabilityId === capabilityId);
    if (!capability) throw new DiscoveryError("CAPABILITY_NOT_FOUND");
    const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
    const pick = (ids: string[]) => ids.map((id) => nodes.get(id)).filter((n): n is PcgNode => n !== undefined).map(nodeSummary);
    const evidenceIds = new Set([
      ...capability.evidenceIds,
      ...capability.verificationEvidenceIds,
      ...capability.navigation.candidates.flatMap((c) => c.steps.flatMap((s) => s.evidenceIds))
    ]);
    return {
      graphId: graph.graphId,
      capability,
      module: nodes.get(capability.moduleNodeId) ? nodeSummary(nodes.get(capability.moduleNodeId)!) : null,
      pages: pick(capability.pageNodeIds),
      states: pick(capability.stateNodeIds),
      elements: pick(capability.elementNodeIds),
      entities: pick(capability.entityNodeIds),
      relationships: graph.edges.filter((e) => e.source === capability.nodeId || e.target === capability.nodeId),
      evidence: graph.evidence.filter((e) => evidenceIds.has(e.evidenceId))
    };
  }

  projection(graphId: string, owner: string, level: ProjectionLevel): GraphProjection {
    return projectGraph(this.load(graphId, owner), level);
  }
}

function nodeSummary(node: PcgNode) {
  return { id: node.id, type: node.type, label: node.label, structural: node.structural, properties: node.properties };
}

export function summarise(capability: CapabilityProfile): CapabilitySummary {
  const shortest = capability.navigation.candidates[0];
  return {
    ...capability,
    navigation: {
      resolved: capability.navigation.resolved,
      reason: capability.navigation.reason,
      candidates: capability.navigation.candidates.length,
      shortestPathSteps: shortest ? shortest.steps.length : null
    },
    targetElements: capability.targetElements.map((e) => ({ nodeId: e.nodeId, label: e.label, elementType: e.elementType, interaction: e.interaction }))
  };
}

/** Graph-level response: nodes, edges, summaries and metrics; no locators. */
function graphView(graph: ProductGraph) {
  const { capabilities, evidence, ...rest } = graph;
  return {
    ...rest,
    capabilities: capabilities.map(summarise),
    evidenceRetained: evidence.length,
    storage: {
      kind: "in_memory" as const,
      survivesRestart: false,
      expiresAt: graph.expiresAt
    }
  };
}

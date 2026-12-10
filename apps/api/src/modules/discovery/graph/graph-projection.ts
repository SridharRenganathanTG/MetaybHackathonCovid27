import type { PcgEdgeType, PcgNodeType, ProductGraph } from "./product-graph.types.js";

/**
 * Lightweight projection for a React Flow canvas. Plain JSON that matches
 * React Flow's node/edge shape (id, type, position, data / id, source,
 * target); the domain model stays independent of the UI library.
 *
 * Never included: locators, evidence ids or evidence content.
 * "business":  product, modules, capabilities, entities.
 * "technical": all node types (pages, states, elements, observations, interactions).
 */

export type ProjectionLevel = "business" | "technical";

export interface FlowNode {
  id: string;
  /** Node type, for the frontend's nodeTypes registry. */
  type: PcgNodeType;
  position: { x: number; y: number };
  data: {
    label: string;
    nodeType: PcgNodeType;
    /** Module (for capabilities) or page (for states) this node belongs to; null otherwise. */
    groupId: string | null;
    structural: boolean;
    risk?: string;
    status?: string;
    verificationScope?: string;
    readiness?: string;
    demoCandidate?: boolean;
  };
}

export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  label: PcgEdgeType;
  data: { relationship: PcgEdgeType; basis: string };
}

export interface GraphProjection {
  graphId: string;
  level: ProjectionLevel;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

const BUSINESS_NODES: PcgNodeType[] = ["PRODUCT", "MODULE", "CAPABILITY", "BUSINESS_ENTITY"];
const BUSINESS_EDGES: PcgEdgeType[] = ["CONTAINS", "PROVIDES", "OPERATES_ON"];
const COLUMN: Record<PcgNodeType, number> = {
  PRODUCT: 0,
  MODULE: 1,
  CAPABILITY: 2,
  BUSINESS_ENTITY: 3,
  APPLICATION_PAGE: 4,
  APPLICATION_STATE: 5,
  UI_ELEMENT: 6,
  INTERACTION: 7,
  OBSERVATION: 8
};

export function projectGraph(graph: ProductGraph, level: ProjectionLevel): GraphProjection {
  const nodeTypes = level === "business" ? new Set(BUSINESS_NODES) : null;
  const nodes = graph.nodes.filter((n) => !nodeTypes || nodeTypes.has(n.type));
  const included = new Set(nodes.map((n) => n.id));
  const capabilities = new Map(graph.capabilities.map((c) => [c.nodeId, c]));
  const pageOfState = new Map(
    graph.edges.filter((e) => e.type === "CONTAINS" && e.properties.relation === "page_renders_state").map((e) => [e.target, e.source])
  );

  const rows = new Map<number, number>();
  const flowNodes: FlowNode[] = nodes.map((node) => {
    const column = COLUMN[node.type];
    const row = rows.get(column) ?? 0;
    rows.set(column, row + 1);
    const capability = capabilities.get(node.id);
    const groupId = capability ? capability.moduleNodeId : node.type === "APPLICATION_STATE" ? (pageOfState.get(node.id) ?? null) : null;
    return {
      id: node.id,
      type: node.type,
      position: { x: column * 280, y: row * 90 },
      data: {
        label: node.label,
        nodeType: node.type,
        groupId: groupId && included.has(groupId) ? groupId : null,
        structural: node.structural,
        ...(capability
          ? {
              risk: capability.risk,
              status: capability.status,
              verificationScope: capability.verificationScope,
              readiness: capability.readiness,
              demoCandidate: capability.demoCandidate
            }
          : {})
      }
    };
  });

  const flowEdges: FlowEdge[] = graph.edges
    .filter((e) => included.has(e.source) && included.has(e.target) && (level === "technical" || BUSINESS_EDGES.includes(e.type)))
    .map((e) => ({ id: e.id, source: e.source, target: e.target, label: e.type, data: { relationship: e.type, basis: e.basis } }));

  return { graphId: graph.graphId, level, nodes: flowNodes, edges: flowEdges };
}

import type {
  GraphEdge,
  GraphEdgeType,
  GraphNode,
  GraphNodeType,
  GraphPropertyValue
} from "./exploration.types.js";

/**
 * Accumulates the navigation graph. Nodes and edges are rejected unless they
 * cite at least one evidence ID, so nothing can enter the graph without an
 * observation behind it. Re-adding an existing node or edge merges evidence.
 */
export class GraphBuilder {
  private readonly nodes = new Map<string, GraphNode>();
  private readonly edges = new Map<string, GraphEdge>();
  private elementNodeCount = 0;
  truncated = false;

  constructor(private readonly maxElementNodes: number) {}

  hasNode(id: string): boolean {
    return this.nodes.has(id);
  }

  getNode(id: string): GraphNode | undefined {
    return this.nodes.get(id);
  }

  /** Returns false (and adds nothing) when the element-node budget is exhausted. */
  addNode(
    id: string,
    type: GraphNodeType,
    label: string,
    properties: Record<string, GraphPropertyValue>,
    evidence: readonly string[]
  ): boolean {
    if (evidence.length === 0) throw new Error(`Graph node ${id} has no evidence`);
    const existing = this.nodes.get(id);
    if (existing) {
      mergeEvidence(existing.evidence, evidence);
      Object.assign(existing.properties, properties);
      return true;
    }
    if (type === "interactive_element" || type === "navigation_group") {
      if (this.elementNodeCount >= this.maxElementNodes) {
        this.truncated = true;
        return false;
      }
      this.elementNodeCount += 1;
    }
    this.nodes.set(id, { id, type, label, properties: { ...properties }, evidence: [...new Set(evidence)] });
    return true;
  }

  addEdge(
    type: GraphEdgeType,
    source: string,
    target: string,
    properties: Record<string, GraphPropertyValue>,
    evidence: readonly string[]
  ): GraphEdge | null {
    if (evidence.length === 0) throw new Error(`Graph edge ${type} ${source}->${target} has no evidence`);
    if (!this.nodes.has(source) || !this.nodes.has(target)) return null;
    const id = `${type}:${source}->${target}`;
    const existing = this.edges.get(id);
    if (existing) {
      mergeEvidence(existing.evidence, evidence);
      Object.assign(existing.properties, properties);
      return existing;
    }
    const edge: GraphEdge = { id, type, source, target, properties: { ...properties }, evidence: [...new Set(evidence)] };
    this.edges.set(id, edge);
    return edge;
  }

  edgesOfType(type: GraphEdgeType): GraphEdge[] {
    return [...this.edges.values()].filter((edge) => edge.type === type);
  }

  build(): { nodes: GraphNode[]; edges: GraphEdge[] } {
    return { nodes: [...this.nodes.values()], edges: [...this.edges.values()] };
  }
}

function mergeEvidence(target: string[], extra: readonly string[]): void {
  for (const id of extra) {
    if (!target.includes(id) && target.length < 50) target.push(id);
  }
}

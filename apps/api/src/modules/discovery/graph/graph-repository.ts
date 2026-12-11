import type { ProductGraph } from "./product-graph.types.js";

/**
 * Storage of product graphs, separate from (and outliving) the temporary
 * discovery session store. Every read is owner-scoped: another client's graph
 * is indistinguishable from a missing one.
 */
export interface ProductGraphRepository {
  /** Fails if the graph id already exists (ids are never overwritten). */
  put(owner: string, graph: ProductGraph): void;
  get(graphId: string, owner: string): ProductGraph | null;
  delete(graphId: string, owner: string): boolean;
  readonly size: number;
  clear(): void;
}

export class GraphIdCollisionError extends Error {
  constructor(graphId: string) {
    super(`Product graph ${graphId} already exists`);
    this.name = "GraphIdCollisionError";
  }
}

/**
 * Bounded, expiring in-memory repository (hackathon prototype): graphs do
 * NOT survive a server restart. The repository holds only the graph itself
 * (redacted labels, paths, locators and evidence references), never the raw
 * exploration result, page content, form values, cookies or credentials.
 */
export class InMemoryProductGraphRepository implements ProductGraphRepository {
  private readonly graphs = new Map<string, { owner: string; graph: ProductGraph; expiresAt: number }>();
  private readonly now: () => number;

  constructor(private readonly options: { ttlMs: number; maxGraphs: number; now?: () => number }) {
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    this.evictExpired();
    return this.graphs.size;
  }

  put(owner: string, graph: ProductGraph): void {
    this.evictExpired();
    if (this.graphs.has(graph.graphId)) throw new GraphIdCollisionError(graph.graphId);
    this.graphs.set(graph.graphId, { owner, graph, expiresAt: Date.parse(graph.expiresAt) });
    while (this.graphs.size > this.options.maxGraphs) {
      const oldest = this.graphs.keys().next().value;
      if (oldest === undefined) break;
      this.graphs.delete(oldest);
    }
  }

  get(graphId: string, owner: string): ProductGraph | null {
    const entry = this.graphs.get(graphId);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.graphs.delete(graphId);
      return null;
    }
    if (entry.owner !== owner) return null;
    // Least recently used goes first when the store is full: a graph a live demo keeps reading is not
    // evicted just because it was created earliest.
    this.graphs.delete(graphId);
    this.graphs.set(graphId, entry);
    return entry.graph;
  }

  delete(graphId: string, owner: string): boolean {
    const entry = this.graphs.get(graphId);
    if (!entry || entry.owner !== owner) return false;
    return this.graphs.delete(graphId);
  }

  clear(): void {
    this.graphs.clear();
  }

  private evictExpired(): void {
    const now = this.now();
    for (const [id, entry] of this.graphs) if (entry.expiresAt <= now) this.graphs.delete(id);
  }
}

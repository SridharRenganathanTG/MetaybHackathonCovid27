import { DiscoveryError } from "../discovery.errors.js";
import type { ExplorationOptions } from "../exploration/exploration.schemas.js";
import type { ExplorationService } from "../exploration/exploration.service.js";
import type { GraphService } from "../graph/graph.service.js";
import type { DemoReadiness } from "../graph/product-graph.types.js";
import type { AnalysisService } from "../intelligence/analysis.service.js";

export const PREPARE_STAGES = ["explore", "analyze", "graph"] as const;
export type PrepareStage = (typeof PREPARE_STAGES)[number];

export type PrepareProgress =
  | { type: "stage"; stage: PrepareStage; status: "started" }
  | { type: "stage"; stage: PrepareStage; status: "completed"; ms: number; summary: Record<string, string | number> };

export interface PreparationResult {
  sessionId: string;
  analysisId: string;
  graphId: string;
  expiresAt: string;
  product: {
    displayName: string;
    name: string | null;
    category: string | null;
    businessPurpose: string | null;
    audience: string[];
    origin: string;
    entryUrl: string;
  };
  readiness: {
    capabilities: number;
    demoCandidates: number;
    byReadiness: Record<DemoReadiness, number>;
    /** Capabilities that can be shown read-only, in graph order (at most 12). */
    demoReady: { capabilityId: string; name: string; module: string }[];
    /** Capabilities that need a human, authentication or validation (at most 12). */
    needsAssistance: { capabilityId: string; name: string; readiness: DemoReadiness }[];
  };
  exploration: { status: string; stopReason: string; pages: number; states: number };
  analysis: { status: string; capabilities: number; modules: number };
  timings: { exploreMs: number; analyzeMs: number; graphMs: number; totalMs: number };
}

export interface PrepareServiceDeps {
  exploration: ExplorationService;
  analysis: AnalysisService;
  graphs: GraphService;
  now?: () => number;
}

/**
 * One server-owned call from a URL to a Product Capability Graph: explore, analyse, build the graph.
 * Each stage is the existing service with its own security policy, budgets and owner checks; nothing
 * produced by a client is trusted between stages (only server-issued ids are passed along).
 */
export class PrepareService {
  constructor(private readonly deps: PrepareServiceDeps) {}

  async prepare(
    url: string,
    owner: string,
    options: { exploration?: ExplorationOptions; displayName?: string },
    signal?: AbortSignal,
    onProgress: (event: PrepareProgress) => void = () => {}
  ): Promise<PreparationResult> {
    const now = this.deps.now ?? Date.now;
    const started = now();
    let sessionId: string | undefined;

    const stage = async <T>(name: PrepareStage, run: () => Promise<T>, summarise: (value: T) => Record<string, string | number>) => {
      onProgress({ type: "stage", stage: name, status: "started" });
      const t = now();
      try {
        const value = await run();
        const ms = now() - t;
        onProgress({ type: "stage", stage: name, status: "completed", ms, summary: summarise(value) });
        return { value, ms };
      } catch (error) {
        throw atStage(error, name, sessionId);
      }
    };

    const explored = await stage(
      "explore",
      () => this.deps.exploration.explore(url, options.exploration, signal, owner),
      (r) => ({ status: r.session.status, pages: r.pages.length, states: r.states.length })
    );
    const exploration = explored.value;
    sessionId = exploration.session.sessionId;
    if (exploration.states.length === 0) {
      throw atStage(new DiscoveryError("EMPTY_PAGE", { message: "Exploration found no application states to analyse." }), "explore", sessionId);
    }

    const analysed = await stage(
      "analyze",
      () => this.deps.analysis.analyze(exploration.session.sessionId, owner, {}, signal),
      (r) => ({ status: r.status, capabilities: r.capabilities.length, modules: r.modules.length })
    );
    if (signal?.aborted) throw atStage(new DiscoveryError("DISCOVERY_TIMEOUT", { message: "Preparation was cancelled." }), "analyze", sessionId);

    const built = await stage(
      "graph",
      async () => this.deps.graphs.create(owner, { sessionId: exploration.session.sessionId, analysisId: analysed.value.analysisId, displayName: options.displayName }),
      (g) => ({ capabilities: g.metrics.capabilities, demoCandidates: g.metrics.demoCandidates })
    );
    const graph = this.deps.graphs.load(built.value.graphId, owner);

    return {
      sessionId: exploration.session.sessionId,
      analysisId: analysed.value.analysisId,
      graphId: graph.graphId,
      expiresAt: graph.expiresAt,
      product: {
        displayName: graph.product.displayName,
        name: graph.product.name,
        category: graph.product.category,
        businessPurpose: graph.product.businessPurpose,
        audience: graph.product.audience,
        origin: graph.product.origin,
        entryUrl: new URL(graph.product.entryPath, graph.product.origin).href
      },
      readiness: {
        capabilities: graph.metrics.capabilities,
        demoCandidates: graph.metrics.demoCandidates,
        byReadiness: graph.metrics.byReadiness,
        demoReady: graph.capabilities
          .filter((c) => c.demoCandidate)
          .slice(0, 12)
          .map((c) => ({ capabilityId: c.capabilityId, name: c.name, module: c.moduleName })),
        needsAssistance: graph.capabilities
          .filter((c) => !c.demoCandidate)
          .slice(0, 12)
          .map((c) => ({ capabilityId: c.capabilityId, name: c.name, readiness: c.readiness }))
      },
      exploration: {
        status: exploration.session.status,
        stopReason: exploration.session.stopReason,
        pages: exploration.pages.length,
        states: exploration.states.length
      },
      analysis: { status: analysed.value.status, capabilities: analysed.value.capabilities.length, modules: analysed.value.modules.length },
      timings: { exploreMs: explored.ms, analyzeMs: analysed.ms, graphMs: built.ms, totalMs: now() - started }
    };
  }
}

/** Keeps the original error code and status, and records which stage failed (and the session, once known). */
function atStage(error: unknown, stage: PrepareStage, sessionId: string | undefined): unknown {
  if (!(error instanceof DiscoveryError)) return error;
  const wrapped = new DiscoveryError(error.code, {
    message: error.message,
    details: { ...(error.details ?? {}), stage },
    ...(error.retryAfterSeconds !== undefined ? { retryAfterSeconds: error.retryAfterSeconds } : {}),
    cause: error.cause ?? error
  });
  wrapped.sessionId = error.sessionId ?? sessionId;
  wrapped.durationMs = error.durationMs;
  return wrapped;
}

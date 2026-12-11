import { DiscoveryError } from "../discovery.errors.js";
import type { ExplorationOptions } from "../exploration/exploration.schemas.js";
import type { ExplorationService } from "../exploration/exploration.service.js";
import type { GraphService } from "../graph/graph.service.js";
import type { IssuedGrant, SessionAuthorisationStore } from "../security/session-authorisation.js";
import type { DemoReadiness } from "../graph/product-graph.types.js";
import type { AnalysisService } from "../intelligence/analysis.service.js";
import type { SignInCredentials } from "../auth/sign-in.js";
import type { SignInVault } from "../auth/sign-in-vault.js";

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
    /** True when discovery signed in with a demo account; the live demo signs in the same way. */
    signInRequired: boolean;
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
  /** Demo-account credentials for signed-in products, kept in memory for the graph's lifetime. */
  signIns?: SignInVault;
  /** Session-scoped domain authorisation (optional; off unless configured). */
  authorisations?: SessionAuthorisationStore;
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
    options: { exploration?: ExplorationOptions; displayName?: string; signIn?: SignInCredentials },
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

    // A host that is not configured may be authorised for this preparation only (session-authorisation.ts).
    // The discovery credential lives only as long as the exploration; the graph keeps the scope instead.
    let authorisation: IssuedGrant | null = null;
    const explored = await stage(
      "explore",
      async () => {
        authorisation = (await this.deps.authorisations?.authoriseDiscovery(url, owner, { signIn: Boolean(options.signIn) })) ?? null;
        try {
          if (options.signIn && !this.deps.signIns) {
            throw new DiscoveryError("SIGN_IN_FAILED", { message: "Signing in to products is not enabled on this server." });
          }
          return await this.deps.exploration.explore(url, options.exploration, signal, owner, authorisation, options.signIn);
        } finally {
          if (authorisation) this.deps.authorisations!.revoke(authorisation.grant.grantId);
        }
      },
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
    const granted = authorisation as IssuedGrant | null;
    if (granted) this.deps.authorisations!.bindGraph(graph.graphId, granted.grant, graph.expiresAt);
    // The live demo signs in again where discovery did: the credentials stay in memory with the graph.
    const signedIn = !!(options.signIn && exploration.signIn);
    if (signedIn) this.deps.signIns!.put(graph.graphId, owner, options.signIn!, exploration.signIn!.loginUrl, graph.expiresAt);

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
        entryUrl: new URL(graph.product.entryPath, graph.product.origin).href,
        signInRequired: signedIn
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

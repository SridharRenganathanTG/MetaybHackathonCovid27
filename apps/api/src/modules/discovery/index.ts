import type { Router } from "express";
import { BrowserManager } from "./browser/browser-manager.js";
import type { DiscoveryConfig } from "./discovery.config.js";
import { createDiscoveryRouter } from "./discovery.routes.js";
import { DiscoveryService } from "./discovery.service.js";
import { ExplorationService } from "./exploration/exploration.service.js";
import { AiClient } from "./intelligence/ai/ai-client.js";
import { FallbackProvider, type AiProvider } from "./intelligence/ai/ai-provider.js";
import { GroqProvider } from "./intelligence/ai/groq-provider.js";
import { AnalysisService } from "./intelligence/analysis.service.js";
import { SessionStore } from "./intelligence/session-store.js";
import { InMemoryProductGraphRepository } from "./graph/graph-repository.js";
import { GraphService } from "./graph/graph.service.js";
import { InMemoryWorkflowRepository, WorkflowService } from "./workflow/workflow.service.js";
import { PrepareService } from "./prepare/prepare.service.js";
import { SignInVault } from "./auth/sign-in-vault.js";
import { systemResolver, type HostResolver } from "./security/dns-guard.js";
import { EgressProxy } from "./security/egress-proxy.js";
import { SessionAuthorisationStore } from "./security/session-authorisation.js";

export interface DiscoveryModule {
  router: Router;
  service: DiscoveryService;
  explorationService: ExplorationService;
  analysisService: AnalysisService;
  sessionStore: SessionStore;
  graphService: GraphService;
  graphRepository: InMemoryProductGraphRepository;
  workflowService: WorkflowService;
  workflowRepository: InMemoryWorkflowRepository;
  prepareService: PrepareService;
  aiClient: AiClient | null;
  browserManager: BrowserManager;
  egressProxy: EgressProxy;
  /**
   * Same network policy, on a fixed loopback port, for the conversation agent's browser (Phase 6).
   * Null when AGENT_EGRESS_PROXY_PORT is 0. Started by start().
   */
  agentEgressProxy: EgressProxy | null;
  /** Phase 8: session-scoped domain grants, shared by both egress proxies and the prepare flow. */
  authorisations: SessionAuthorisationStore;
  /** Starts long-lived listeners (the agent egress proxy); resolves to its URL, or null. */
  start(): Promise<string | null>;
  /** Closes all browser contexts, the browser process and the egress proxy. */
  shutdown(): Promise<void>;
}

export interface DiscoveryModuleOptions {
  resolver?: HostResolver;
  /** Overrides the configured AI provider (tests use a deterministic mock). */
  aiProvider?: AiProvider | null;
}

/**
 * Composition root for discovery (Phase 1), exploration (Phase 2), semantic
 * analysis (Phase 3) and the product capability graph (Phase 4). Nothing is launched until the first request: the egress
 * proxy and Chromium start lazily and are shared by both browser services.
 */
export function createDiscoveryModule(config: DiscoveryConfig, options: DiscoveryModuleOptions = {}): DiscoveryModule {
  const resolver = options.resolver ?? systemResolver;
  const authorisations = new SessionAuthorisationStore(
    config.sessionAuthorisation ?? { enabled: false, discoveryTtlMs: 0, demoTtlMs: 0, maxGrants: 0 },
    config.policy,
    resolver
  );
  const egressProxy = new EgressProxy({ policy: config.policy, resolver, authorisations });
  const browserManager = new BrowserManager({
    egressProxy,
    maxConcurrentSessions: config.maxConcurrentSessions,
    maxQueuedSessions: config.maxQueuedSessions,
    queueTimeoutMs: config.queueTimeoutMs,
    launchTimeoutMs: config.launchTimeoutMs,
    contextCloseTimeoutMs: config.contextCloseTimeoutMs,
    chromiumSandbox: config.chromiumSandbox
  });
  const intelligence = config.intelligence;
  const sessionStore = new SessionStore({ ttlMs: intelligence.sessionTtlMs, maxSessions: intelligence.maxStoredSessions });
  const dependencies = { config, browserManager, egressProxy, resolver };
  const service = new DiscoveryService(dependencies);
  const explorationService = new ExplorationService({ ...dependencies, sessionStore });

  let provider: AiProvider | null = null;
  let unavailableReason: string | null = null;
  if (options.aiProvider !== undefined) {
    provider = options.aiProvider;
    if (!provider) unavailableReason = "No AI provider configured.";
  } else if (intelligence.provider.kind !== "none") {
    provider = new GroqProvider(intelligence.provider);
    if (intelligence.fallbackProvider.kind !== "none") provider = new FallbackProvider(provider, new GroqProvider(intelligence.fallbackProvider));
  } else {
    unavailableReason = intelligence.provider.reason;
  }
  const aiClient = provider
    ? new AiClient(provider, {
        timeoutMs: intelligence.requestTimeoutMs,
        maxRetries: intelligence.maxRetries,
        maxConcurrency: intelligence.maxConcurrency,
        cacheTtlMs: intelligence.cacheTtlMs,
        cacheMaxEntries: intelligence.cacheMaxEntries
      })
    : null;
  const analysisService = new AnalysisService({ config: intelligence, store: sessionStore, client: aiClient, unavailableReason });
  const graphRepository = new InMemoryProductGraphRepository({ ttlMs: config.graph.ttlMs, maxGraphs: config.graph.maxGraphs });
  const graphService = new GraphService({ config: config.graph, sessions: sessionStore, repository: graphRepository });
  const workflowRepository = new InMemoryWorkflowRepository({ maxWorkflows: config.workflow.maxWorkflows });
  const workflowService = new WorkflowService({
    config: config.workflow,
    graphs: graphService,
    repository: workflowRepository,
    client: aiClient,
    unavailableReason
  });
  // Demo-account sign-in for products behind a login (on unless DISCOVERY_SIGN_IN=false).
  const signIns = process.env.DISCOVERY_SIGN_IN === "false" ? undefined : new SignInVault();
  const prepareService = new PrepareService({
    ...(signIns ? { signIns } : {}),
    exploration: explorationService,
    analysis: analysisService,
    graphs: graphService,
    authorisations
  });
  const agentEgressProxy =
    config.agentEgressProxyPort > 0 ? new EgressProxy({ policy: config.policy, resolver, listenPort: config.agentEgressProxyPort, listenHost: config.agentEgressProxyHost, authorisations }) : null;

  if (process.env.NODE_ENV !== "test") {
    if (config.access.apiKeys.length === 0) {
      console.warn(
        config.access.production
          ? "[discovery] DISCOVERY_API_KEYS is not set: /explore and /analyze are disabled in production."
          : "[discovery] DISCOVERY_API_KEYS is not set: discovery endpoints are unauthenticated (development only)."
      );
    }
    if (!aiClient) console.warn(`[discovery] Semantic analysis is unavailable: ${unavailableReason}`);
    if (process.env.AI_FALLBACK_PROVIDER) {
      console.warn("[discovery] AI_FALLBACK_PROVIDER is ignored: automatic provider fallback is not enabled in this phase.");
    }
  }

  return {
    router: createDiscoveryRouter(service, explorationService, config.access, {
      service: analysisService,
      requestsPerMinute: intelligence.analyzeRequestsPerMinute
    }, {
      service: graphService,
      createPerMinute: config.graph.createRequestsPerMinute,
      readPerMinute: config.graph.readRequestsPerMinute
    }, {
      service: workflowService,
      createPerMinute: config.workflow.createRequestsPerMinute
    }, { service: prepareService, ...(signIns ? { signIns } : {}) }, { graphs: graphService, authorisations }),
    service,
    explorationService,
    analysisService,
    sessionStore,
    graphService,
    graphRepository,
    workflowService,
    workflowRepository,
    prepareService,
    aiClient,
    browserManager,
    egressProxy,
    agentEgressProxy,
    authorisations,
    start: async () => (agentEgressProxy ? agentEgressProxy.start() : null),
    shutdown: async () => {
      await agentEgressProxy?.stop();
      authorisations.clear();
      sessionStore.clear();
      graphRepository.clear();
      workflowRepository.clear();
      aiClient?.clearCache();
      await browserManager.shutdown();
    }
  };
}

export { loadDiscoveryConfig, DiscoveryConfigError, type DiscoveryConfig } from "./discovery.config.js";
export { DiscoveryError, type DiscoveryErrorCode } from "./discovery.errors.js";
export type { DiscoveryResult } from "./discovery.types.js";
export type { ExplorationResult } from "./exploration/exploration.types.js";
export type { AnalysisResult } from "./intelligence/analysis.service.js";

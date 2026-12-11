import { z } from "zod";
import type { ExtractionScriptLimits } from "./extraction/browser-scripts.js";
import type { NavigationLimits } from "./navigation/navigation-discovery.js";
import { parsePrivateNetworkExceptions } from "./security/ip-policy.js";
import { parseDomainRule, type NetworkPolicy } from "./security/network-policy.js";
import type { SessionAuthorisationConfig } from "./security/session-authorisation.js";
import { loadIntelligenceConfig, type IntelligenceConfig } from "./intelligence/intelligence.config.js";
import { loadGraphConfig, type GraphConfig } from "./graph/graph.config.js";
import { loadWorkflowConfig, type WorkflowConfig } from "./workflow/workflow.config.js";

/**
 * Discovery configuration, read from environment variables and validated at
 * startup so that misconfiguration fails fast instead of at request time.
 */

export interface ReadinessOptions {
  loadTimeoutMs: number;
  networkIdleTimeoutMs: number;
  quietMs: number;
  maxStabilityWaitMs: number;
}

export interface ExtractionLimits extends ExtractionScriptLimits {
  evaluationTimeoutMs: number;
}

export interface DiscoveryConfig {
  policy: NetworkPolicy;
  maxConcurrentSessions: number;
  maxQueuedSessions: number;
  queueTimeoutMs: number;
  navigationTimeoutMs: number;
  sessionTimeoutMs: number;
  launchTimeoutMs: number;
  contextCloseTimeoutMs: number;
  chromiumSandbox: boolean;
  readiness: ReadinessOptions;
  extraction: ExtractionLimits;
  navigation: NavigationLimits;
  exploration: ExplorationConfig;
  access: AccessConfig;
  intelligence: IntelligenceConfig;
  graph: GraphConfig;
  workflow: WorkflowConfig;
  /** Fixed loopback port for the agent browser's egress proxy; 0 = disabled. */
  agentEgressProxyPort: number;
  /** Address the agent egress proxy listens on (loopback by default). */
  agentEgressProxyHost: string;
  /** Phase 8: per-session authorisation of one public host outside the configured allowlist. Off by default. */
  sessionAuthorisation: SessionAuthorisationConfig;
}

/** Resource budget for one multi-page exploration. */
export interface ExplorationBudget {
  maxPages: number;
  maxDepth: number;
  timeoutMs: number;
  maxInteractionsPerPage: number;
  maxRetries: number;
}

export interface ExplorationConfig {
  /** Budget used when the client does not specify a value. */
  defaults: ExplorationBudget;
  /** Server-side ceilings; client requests are clamped to these. */
  limits: ExplorationBudget;
  maxConcurrentExplorations: number;
  /** Visits allowed per URL pattern (numeric/opaque path segments and query values ignored). */
  maxVisitsPerUrlPattern: number;
  /** Bound on observed-element nodes in the returned graph. */
  maxGraphElementNodes: number;
}

export interface AccessConfig {
  /** Accepted API keys. When non-empty, every discovery endpoint requires one. */
  apiKeys: string[];
  /** Multi-page exploration is refused in production unless API keys are configured. */
  production: boolean;
  exploreRequestsPerMinute: number;
}

const integer = (fallback: number, min: number, max: number) =>
  z.preprocess(
    (value) => (value === undefined || value === "" ? undefined : Number(value)),
    z.number().int().min(min).max(max).default(fallback)
  );

const boolean = (fallback: boolean) =>
  z
    .enum(["true", "false", "1", "0"])
    .optional()
    .transform((value) => (value === undefined ? fallback : value === "true" || value === "1"));

const list = (value: string): string[] =>
  value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

const environmentSchema = z.object({
  NODE_ENV: z.string().optional(),
  DISCOVERY_ALLOWED_DOMAINS: z.string().default(""),
  DISCOVERY_ALLOWED_PORTS: z.string().default("80,443"),
  DISCOVERY_PRIVATE_NETWORK_EXCEPTIONS: z.string().default(""),
  DISCOVERY_ALLOW_THIRD_PARTY_SUBRESOURCES: boolean(false),
  DISCOVERY_MAX_CONCURRENT_SESSIONS: integer(2, 1, 10),
  DISCOVERY_MAX_QUEUED_SESSIONS: integer(4, 0, 100),
  DISCOVERY_QUEUE_TIMEOUT_MS: integer(10_000, 0, 120_000),
  DISCOVERY_NAVIGATION_TIMEOUT_MS: integer(20_000, 1_000, 120_000),
  DISCOVERY_SESSION_TIMEOUT_MS: integer(45_000, 5_000, 300_000),
  DISCOVERY_CHROMIUM_SANDBOX: boolean(true),
  DISCOVERY_EXPLORE_DEFAULT_MAX_PAGES: integer(15, 1, 100),
  DISCOVERY_EXPLORE_DEFAULT_MAX_DEPTH: integer(3, 0, 10),
  DISCOVERY_EXPLORE_DEFAULT_TIMEOUT_MS: integer(90_000, 10_000, 600_000),
  DISCOVERY_EXPLORE_DEFAULT_MAX_INTERACTIONS: integer(5, 0, 20),
  DISCOVERY_EXPLORE_DEFAULT_MAX_RETRIES: integer(1, 0, 3),
  DISCOVERY_EXPLORE_MAX_PAGES_LIMIT: integer(30, 1, 100),
  DISCOVERY_EXPLORE_MAX_DEPTH_LIMIT: integer(5, 0, 10),
  DISCOVERY_EXPLORE_TIMEOUT_LIMIT_MS: integer(180_000, 10_000, 600_000),
  DISCOVERY_EXPLORE_MAX_INTERACTIONS_LIMIT: integer(10, 0, 20),
  DISCOVERY_EXPLORE_MAX_RETRIES_LIMIT: integer(2, 0, 3),
  DISCOVERY_MAX_CONCURRENT_EXPLORATIONS: integer(1, 1, 5),
  DISCOVERY_API_KEYS: z.string().default(""),
  DISCOVERY_EXPLORE_RATE_LIMIT_PER_MINUTE: integer(6, 1, 600),
  // Loopback port of a second egress proxy, with the same network policy, for the conversation agent's
  // browser (Phase 6). 0 disables it.
  AGENT_EGRESS_PROXY_PORT: integer(0, 0, 65_535),
  // Address the agent egress proxy listens on. Loopback (the default) when the agent runs on the same machine;
  // "::" when the agent is a separate service on a private network (e.g. Railway). Never expose it publicly.
  AGENT_EGRESS_PROXY_HOST: z.enum(["127.0.0.1", "::1", "::", "0.0.0.0"]).default("127.0.0.1"),
  // Phase 8: session-scoped authorisation of a public site the user submits. Opt-in; never applies to IP
  // literals, reserved names or hosts that resolve to non-public addresses.
  DISCOVERY_SESSION_AUTHORISATION: boolean(false),
  DISCOVERY_SESSION_DISCOVERY_TTL_MS: integer(30 * 60_000, 60_000, 2 * 60 * 60_000),
  DISCOVERY_SESSION_DEMO_TTL_MS: integer(60 * 60_000, 60_000, 4 * 60 * 60_000),
  DISCOVERY_SESSION_MAX_GRANTS: integer(100, 1, 1_000)
});

export const DEFAULT_EXTRACTION_LIMITS: ExtractionLimits = {
  maxNodes: 30_000,
  maxTextLength: 200,
  maxAnchors: 1_500,
  maxSelectOptions: 50,
  maxTableColumns: 40,
  evaluationTimeoutMs: 10_000,
  perKind: {
    link: 300,
    button: 200,
    input: 150,
    select: 50,
    tab: 100,
    tablist: 30,
    dialog: 30,
    table: 30,
    heading: 150,
    navigation: 20,
    menu: 30,
    menuitem: 200,
    form: 30
  }
};

export const DEFAULT_NAVIGATION_LIMITS: NavigationLimits = {
  maxTargets: 300,
  maxExternalLinks: 150,
  maxLabelsPerTarget: 5,
  maxSourcesPerTarget: 10
};

export const DEFAULT_READINESS: ReadinessOptions = {
  loadTimeoutMs: 5_000,
  networkIdleTimeoutMs: 3_000,
  quietMs: 500,
  maxStabilityWaitMs: 4_000
};

export class DiscoveryConfigError extends Error {
  constructor(message: string) {
    super(`Invalid discovery configuration: ${message}`);
    this.name = "DiscoveryConfigError";
  }
}

export function loadDiscoveryConfig(env: NodeJS.ProcessEnv = process.env): DiscoveryConfig {
  const parsed = environmentSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
    throw new DiscoveryConfigError(problems.join("; "));
  }
  const values = parsed.data;

  let policy: NetworkPolicy;
  try {
    const ports = list(values.DISCOVERY_ALLOWED_PORTS).map((entry) => {
      const port = Number(entry);
      if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error(`invalid port "${entry}"`);
      return port;
    });
    if (ports.length === 0) throw new Error("DISCOVERY_ALLOWED_PORTS must list at least one port");

    const exceptions = list(values.DISCOVERY_PRIVATE_NETWORK_EXCEPTIONS);
    if (exceptions.length > 0 && values.NODE_ENV === "production") {
      throw new Error("DISCOVERY_PRIVATE_NETWORK_EXCEPTIONS must not be set in production");
    }

    policy = {
      allowedDomains: list(values.DISCOVERY_ALLOWED_DOMAINS).map(parseDomainRule),
      allowedPorts: new Set(ports),
      privateNetworkExceptions: parsePrivateNetworkExceptions(exceptions),
      allowThirdPartySubresources: values.DISCOVERY_ALLOW_THIRD_PARTY_SUBRESOURCES
    };
  } catch (error) {
    throw new DiscoveryConfigError(error instanceof Error ? error.message : String(error));
  }

  if (values.DISCOVERY_SESSION_TIMEOUT_MS < values.DISCOVERY_NAVIGATION_TIMEOUT_MS + 2_000) {
    throw new DiscoveryConfigError(
      "DISCOVERY_SESSION_TIMEOUT_MS must exceed DISCOVERY_NAVIGATION_TIMEOUT_MS by at least 2000 ms"
    );
  }

  const limits: ExplorationBudget = {
    maxPages: values.DISCOVERY_EXPLORE_MAX_PAGES_LIMIT,
    maxDepth: values.DISCOVERY_EXPLORE_MAX_DEPTH_LIMIT,
    timeoutMs: values.DISCOVERY_EXPLORE_TIMEOUT_LIMIT_MS,
    maxInteractionsPerPage: values.DISCOVERY_EXPLORE_MAX_INTERACTIONS_LIMIT,
    maxRetries: values.DISCOVERY_EXPLORE_MAX_RETRIES_LIMIT
  };
  const defaults: ExplorationBudget = {
    maxPages: values.DISCOVERY_EXPLORE_DEFAULT_MAX_PAGES,
    maxDepth: values.DISCOVERY_EXPLORE_DEFAULT_MAX_DEPTH,
    timeoutMs: values.DISCOVERY_EXPLORE_DEFAULT_TIMEOUT_MS,
    maxInteractionsPerPage: values.DISCOVERY_EXPLORE_DEFAULT_MAX_INTERACTIONS,
    maxRetries: values.DISCOVERY_EXPLORE_DEFAULT_MAX_RETRIES
  };
  for (const key of Object.keys(defaults) as Array<keyof ExplorationBudget>) {
    if (defaults[key] > limits[key]) {
      throw new DiscoveryConfigError(`exploration default ${key} (${defaults[key]}) exceeds its server limit (${limits[key]})`);
    }
  }

  const apiKeys = list(values.DISCOVERY_API_KEYS);
  if (apiKeys.some((key) => key.length < 24)) {
    throw new DiscoveryConfigError("every DISCOVERY_API_KEYS entry must be at least 24 characters");
  }

  return {
    policy,
    exploration: {
      defaults,
      limits,
      maxConcurrentExplorations: values.DISCOVERY_MAX_CONCURRENT_EXPLORATIONS,
      maxVisitsPerUrlPattern: 3,
      maxGraphElementNodes: 1_500
    },
    access: {
      apiKeys,
      production: values.NODE_ENV === "production",
      exploreRequestsPerMinute: values.DISCOVERY_EXPLORE_RATE_LIMIT_PER_MINUTE
    },
    maxConcurrentSessions: values.DISCOVERY_MAX_CONCURRENT_SESSIONS,
    maxQueuedSessions: values.DISCOVERY_MAX_QUEUED_SESSIONS,
    queueTimeoutMs: values.DISCOVERY_QUEUE_TIMEOUT_MS,
    navigationTimeoutMs: values.DISCOVERY_NAVIGATION_TIMEOUT_MS,
    sessionTimeoutMs: values.DISCOVERY_SESSION_TIMEOUT_MS,
    launchTimeoutMs: 30_000,
    contextCloseTimeoutMs: 5_000,
    chromiumSandbox: values.DISCOVERY_CHROMIUM_SANDBOX,
    readiness: { ...DEFAULT_READINESS },
    extraction: { ...DEFAULT_EXTRACTION_LIMITS, perKind: { ...DEFAULT_EXTRACTION_LIMITS.perKind } },
    navigation: { ...DEFAULT_NAVIGATION_LIMITS },
    intelligence: loadIntelligenceConfigOrThrow(env),
    graph: loadGraphConfigOrThrow(env),
    workflow: wrapConfig(() => loadWorkflowConfig(env)),
    agentEgressProxyPort: values.AGENT_EGRESS_PROXY_PORT,
    agentEgressProxyHost: values.AGENT_EGRESS_PROXY_HOST,
    sessionAuthorisation: {
      enabled: values.DISCOVERY_SESSION_AUTHORISATION,
      discoveryTtlMs: values.DISCOVERY_SESSION_DISCOVERY_TTL_MS,
      demoTtlMs: values.DISCOVERY_SESSION_DEMO_TTL_MS,
      maxGrants: values.DISCOVERY_SESSION_MAX_GRANTS
    }
  };
}

function wrapConfig<T>(load: () => T): T {
  try {
    return load();
  } catch (error) {
    throw new DiscoveryConfigError(error instanceof Error ? error.message : String(error));
  }
}

function loadGraphConfigOrThrow(env: NodeJS.ProcessEnv): GraphConfig {
  try {
    return loadGraphConfig(env);
  } catch (error) {
    throw new DiscoveryConfigError(error instanceof Error ? error.message : String(error));
  }
}

function loadIntelligenceConfigOrThrow(env: NodeJS.ProcessEnv): IntelligenceConfig {
  try {
    return loadIntelligenceConfig(env);
  } catch (error) {
    throw new DiscoveryConfigError(error instanceof Error ? error.message : String(error));
  }
}

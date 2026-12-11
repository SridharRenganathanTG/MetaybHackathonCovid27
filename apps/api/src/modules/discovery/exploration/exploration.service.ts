import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { BrowserManager } from "../browser/browser-manager.js";
import { CapacityError, Semaphore } from "../browser/semaphore.js";
import type { DiscoveryConfig } from "../discovery.config.js";
import { DiscoveryError } from "../discovery.errors.js";
import type { HostResolver } from "../security/dns-guard.js";
import type { EgressProxy } from "../security/egress-proxy.js";
import { preflightTarget, toDiscoveryError } from "../session/page-session.js";
import type { IssuedGrant } from "../security/session-authorisation.js";
import type { SignInCredentials } from "../auth/sign-in.js";
import { resolveBudget, type ExplorationOptions } from "./exploration.schemas.js";
import type { ExplorationResult } from "./exploration.types.js";
import { ExplorationRun } from "./exploration-run.js";
import type { SessionStore } from "../intelligence/session-store.js";

export interface ExplorationServiceDependencies {
  config: DiscoveryConfig;
  browserManager: BrowserManager;
  egressProxy: EgressProxy;
  resolver: HostResolver;
  /** Completed sessions are kept here (bounded, expiring) for semantic analysis. */
  sessionStore?: SessionStore;
}

/**
 * Hard-deadline headroom on top of the exploration time budget: the run stops
 * itself at the budget, this only bounds the last in-flight page so that a
 * wedged page can never hold a browser context indefinitely.
 */
const HARD_DEADLINE_HEADROOM_MS = 20_000;

/**
 * Multi-page exploration (Phase 2). Each exploration holds one browser
 * session slot and one exploration slot for its whole duration; excess
 * requests are rejected immediately rather than queued.
 */
export class ExplorationService {
  private readonly slots: Semaphore;

  constructor(private readonly deps: ExplorationServiceDependencies) {
    this.slots = new Semaphore(deps.config.exploration.maxConcurrentExplorations, 0);
  }

  get activeExplorations(): number {
    return this.slots.activeCount;
  }

  /**
   * @param owner client identity the stored session is bound to (see clientIdentity).
   */
  async explore(
    rawUrl: string,
    options: ExplorationOptions | undefined,
    signal?: AbortSignal,
    owner?: string,
    /** Session-scoped authorisation for this exploration (prepare), if its host is not configured. */
    authorisation?: IssuedGrant | null,
    /** Demo-account credentials to sign in with before exploring (prepare only). Never stored with the session. */
    signIn?: SignInCredentials
  ): Promise<ExplorationResult> {
    const sessionId = randomUUID();
    const startedAt = new Date();
    const startedPerf = performance.now();
    const { effective, clamped } = resolveBudget(options, this.deps.config.exploration);

    let release: (() => void) | undefined;
    try {
      try {
        release = await this.slots.acquire(0);
      } catch (error) {
        if (error instanceof CapacityError) {
          throw new DiscoveryError("RESOURCE_EXHAUSTED", {
            message: "The maximum number of concurrent explorations is running. Retry later.",
            retryAfterSeconds: 30
          });
        }
        throw error;
      }

      // One policy for every check of this session: preflight, request guard, page checks and (through the
      // context's proxy credentials) the egress proxy.
      const config = authorisation ? { ...this.deps.config, policy: authorisation.policy } : this.deps.config;
      const startUrl = await preflightTarget(rawUrl, config.policy, this.deps.resolver);
      const run = new ExplorationRun(
        { config, egressProxy: this.deps.egressProxy },
        { sessionId, startUrl, budget: effective, clamped, startedAt, startedPerf, ...(signal ? { signal } : {}), ...(signIn ? { signIn } : {}) }
      );
      const explored = await this.deps.browserManager.withSession(
        { deadlineMs: effective.timeoutMs + HARD_DEADLINE_HEADROOM_MS, ...(authorisation ? { proxyCredentials: authorisation.credentials } : {}) },
        (context) => run.run(context)
      );
      const result: ExplorationResult = run.loginUrl ? { ...explored, signIn: { loginUrl: run.loginUrl } } : explored;
      if (owner !== undefined && this.deps.sessionStore) {
        this.deps.sessionStore.put({ owner, result, snapshots: run.stateSnapshots });
      }
      return result;
    } catch (error) {
      const discoveryError = toDiscoveryError(error);
      discoveryError.sessionId = sessionId;
      discoveryError.durationMs = Math.round(performance.now() - startedPerf);
      throw discoveryError;
    } finally {
      release?.();
    }
  }
}

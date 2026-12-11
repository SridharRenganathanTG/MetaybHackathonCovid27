import type { BrowserContext, Page, Request } from "playwright";
import { evaluateRequestTarget, type NetworkPolicy, type RequestBlockReason } from "./network-policy.js";

/**
 * Per-session request interception (defence in depth; the egress proxy is the
 * authoritative network control).
 *
 *  - Top-level navigations of the discovery page must target an authorised
 *    domain, so page scripts cannot steer the browser to another site.
 *  - Navigations of any other page (popups) are aborted.
 *  - Subresources are checked synchronously for protocol, credentials, port,
 *    reserved hostnames and blocked IP literals, and for authorised domains
 *    unless third-party subresources are allowed.
 *  - Heavy media is not loaded.
 *  - Optional (exploration): requests with state-changing HTTP methods are
 *    blocked, and while an interaction lock is held every top-level navigation
 *    is cancelled so that a click can never leave the current page.
 *
 * Note: Playwright does not re-invoke route handlers for redirect hops; those
 * are enforced by the egress proxy and by post-navigation checks.
 */

export type GuardBlockReason =
  | RequestBlockReason
  | "popup_navigation"
  | "media"
  | "mutation_method"
  | "interaction_navigation";

export interface BlockedRequestSummary {
  total: number;
  byReason: Partial<Record<GuardBlockReason, number>>;
  sampleHosts: string[];
  /** Top-level navigations to unauthorised or blocked destinations. */
  blockedTopLevelNavigations: Array<{ url: string; reason: RequestBlockReason }>;
  /** Requests blocked because their HTTP method can change server state. */
  blockedMutations: Array<{ method: string; url: string }>;
  /** Navigations cancelled because they were triggered during an interaction. */
  interactionNavigations: string[];
}

export interface RequestGuardOptions {
  /** Block every request whose method is not GET, HEAD or OPTIONS. */
  blockMutatingMethods?: boolean;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const MAX_SAMPLE_HOSTS = 10;
const MAX_RECORDED = 20;

export class RequestGuard {
  private primaryPage: Page | null = null;
  private interactionLock = false;
  readonly summary: BlockedRequestSummary = {
    total: 0,
    byReason: {},
    sampleHosts: [],
    blockedTopLevelNavigations: [],
    blockedMutations: [],
    interactionNavigations: []
  };

  constructor(
    private readonly policy: NetworkPolicy,
    private readonly options: RequestGuardOptions = {}
  ) {}

  async install(context: BrowserContext): Promise<void> {
    await context.route("**/*", async (route, request) => {
      const reason = this.evaluate(request);
      if (reason && request.isNavigationRequest() && reason !== "popup_navigation") {
        // Answering a navigation with 204 No Content makes the browser cancel it and
        // keep the current document. Aborting would replace the page with an error page.
        await route.fulfill({ status: 204, body: "" }).catch(() => undefined);
      } else if (reason) {
        await route.abort("blockedbyclient").catch(() => undefined);
      } else {
        await route.continue().catch(() => undefined);
      }
    });
  }

  setPrimaryPage(page: Page): void {
    this.primaryPage = page;
  }

  /**
   * Sign-in window: while open, a state-changing request (the login form's submission) may proceed, but only to
   * an authorised host. Opened by sign-in.ts around one form submission and closed right after it.
   */
  setSignInWindow(open: boolean): void {
    this.signInWindow = open;
  }

  private signInWindow = false;

  /** While locked, every top-level navigation of the primary page is cancelled. */
  setInteractionLock(locked: boolean): void {
    this.interactionLock = locked;
  }

  /** Number of navigations cancelled under the interaction lock so far. */
  get interactionNavigationCount(): number {
    return this.summary.byReason.interaction_navigation ?? 0;
  }

  get mutationBlockCount(): number {
    return this.summary.byReason.mutation_method ?? 0;
  }

  /** Monotonic count of blocked top-level navigations (the recorded list is capped). */
  get topLevelBlockCount(): number {
    return this.topLevelBlocks;
  }

  private topLevelBlocks = 0;

  /** Returns a block reason, or null when the request may proceed. */
  private evaluate(request: Request): GuardBlockReason | null {
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return this.block(null, "invalid_url", false);
    }

    let isTopLevel = false;
    let isPrimary = true;
    if (request.isNavigationRequest()) {
      try {
        const frame = request.frame();
        isTopLevel = frame.parentFrame() === null;
        isPrimary = this.primaryPage === null || frame.page() === this.primaryPage;
      } catch {
        isTopLevel = true; // unknown origin of a navigation: apply the strictest rule
      }
    }
    if (isTopLevel && !isPrimary) return this.block(url, "popup_navigation", false);
    if (request.resourceType() === "media") return this.block(url, "media", false);

    const method = request.method().toUpperCase();
    const signInSubmission =
      this.signInWindow && !SAFE_METHODS.has(method) && evaluateRequestTarget(url, this.policy, { requireAuthorisedDomain: true }).allowed;
    if (this.options.blockMutatingMethods && !SAFE_METHODS.has(method) && !signInSubmission) {
      if (this.summary.blockedMutations.length < MAX_RECORDED) {
        this.summary.blockedMutations.push({ method, url: `${url.origin}${url.pathname}` });
      }
      return this.block(url, "mutation_method", false);
    }
    if (isTopLevel && this.interactionLock) {
      if (this.summary.interactionNavigations.length < MAX_RECORDED) {
        this.summary.interactionNavigations.push(`${url.origin}${url.pathname}`);
      }
      return this.block(url, "interaction_navigation", false);
    }

    const decision = evaluateRequestTarget(url, this.policy, {
      requireAuthorisedDomain: isTopLevel || !this.policy.allowThirdPartySubresources
    });
    if (!decision.allowed) return this.block(url, decision.reason ?? "invalid_url", isTopLevel);
    return null;
  }

  private block<R extends GuardBlockReason>(url: URL | null, reason: R, topLevel: boolean): R {
    this.summary.total += 1;
    this.summary.byReason[reason] = (this.summary.byReason[reason] ?? 0) + 1;
    if (url && url.hostname && reason !== "media" && !this.summary.sampleHosts.includes(url.hostname) &&
        this.summary.sampleHosts.length < MAX_SAMPLE_HOSTS) {
      this.summary.sampleHosts.push(url.hostname);
    }
    if (topLevel) this.topLevelBlocks += 1;
    if (topLevel && url && this.summary.blockedTopLevelNavigations.length < MAX_RECORDED) {
      this.summary.blockedTopLevelNavigations.push({ url: url.origin, reason: reason as RequestBlockReason });
    }
    return reason;
  }
}

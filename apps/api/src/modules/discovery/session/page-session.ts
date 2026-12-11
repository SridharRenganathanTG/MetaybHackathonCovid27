import { createHash, randomUUID } from "node:crypto";
import type { BrowserContext, Page, Request, Response } from "playwright";
import type { DiscoveryConfig, ReadinessOptions } from "../discovery.config.js";
import { DiscoveryError, isDiscoveryError } from "../discovery.errors.js";
import type { RawExtraction } from "../discovery.schemas.js";
import type { DiscoveryWarning, PageCaptureEvidence } from "../discovery.types.js";
import { buildObservations, type ObservationSet } from "../extraction/observation-builder.js";
import { captureRawExtraction, waitForPageReadiness } from "../extraction/page-capture.js";
import { Sanitizer } from "../extraction/sanitize.js";
import { resolveAllowedAddresses, ResolutionError, type HostResolver } from "../security/dns-guard.js";
import { POLICY_DENIAL_REASONS, type EgressDenialRecord, type EgressProxy } from "../security/egress-proxy.js";
import {
  exceptionsFor,
  effectivePort,
  evaluateRequestTarget,
  normaliseHostname,
  validateDiscoveryUrl,
  type NetworkPolicy
} from "../security/network-policy.js";
import { RequestGuard, type RequestGuardOptions } from "../security/request-guard.js";

/**
 * Building blocks shared by single-page discovery (Phase 1) and multi-page
 * exploration (Phase 2): URL preflight, a guarded page inside an isolated
 * context, guarded navigation with post-navigation authorisation checks, and
 * evidence-backed observation of the current page state.
 */

export const VIEWPORT = { width: 1366, height: 900 };

const UNREACHABLE_NETWORK_ERRORS = new Set([
  "ERR_NAME_NOT_RESOLVED",
  "ERR_NAME_RESOLUTION_FAILED",
  "ERR_CONNECTION_REFUSED",
  "ERR_CONNECTION_RESET",
  "ERR_CONNECTION_CLOSED",
  "ERR_CONNECTION_FAILED",
  "ERR_CONNECTION_TIMED_OUT",
  "ERR_ADDRESS_UNREACHABLE",
  "ERR_INTERNET_DISCONNECTED",
  "ERR_EMPTY_RESPONSE",
  "ERR_TIMED_OUT",
  "ERR_TOO_MANY_REDIRECTS",
  "ERR_INVALID_RESPONSE",
  "ERR_INVALID_REDIRECT",
  "ERR_UNSAFE_REDIRECT"
]);

/** Validate a user-supplied URL and check that its DNS answer is permitted. */
export async function preflightTarget(rawUrl: string, policy: NetworkPolicy, resolver: HostResolver): Promise<URL> {
  const url = validateDiscoveryUrl(rawUrl, policy);
  try {
    await resolveAllowedAddresses(url.hostname, exceptionsFor(url.hostname, policy), resolver);
  } catch (error) {
    if (error instanceof ResolutionError) {
      if (error.reason === "blocked_ip") throw new DiscoveryError("DESTINATION_BLOCKED");
      throw new DiscoveryError("TARGET_UNREACHABLE", {
        message: "The website's hostname could not be resolved.",
        details: { reason: error.reason }
      });
    }
    throw error;
  }
  return url;
}

export interface NavigationOutcome {
  /** Null for same-document (hash or history API) navigations. */
  httpStatus: number | null;
  redirectChain: string[];
  sameDocument: boolean;
}

export interface ObservedState {
  raw: RawExtraction;
  observations: ObservationSet;
  sanitizer: Sanitizer;
  extractedUrl: URL;
  sourceUrl: string;
  observedAt: string;
  stable: boolean;
  pageCapture: PageCaptureEvidence;
}

export interface PageSessionDependencies {
  config: DiscoveryConfig;
  egressProxy: EgressProxy;
}

export class PageSession {
  popupsClosed = 0;
  dialogsDismissed = 0;

  private constructor(
    readonly context: BrowserContext,
    readonly page: Page,
    readonly guard: RequestGuard,
    private readonly deps: PageSessionDependencies
  ) {}

  /** One page in the session's isolated context, behind the request guard. */
  static async open(
    context: BrowserContext,
    deps: PageSessionDependencies,
    guardOptions: RequestGuardOptions = {}
  ): Promise<PageSession> {
    const guard = new RequestGuard(deps.config.policy, guardOptions);
    await guard.install(context);
    const page = await context.newPage();
    guard.setPrimaryPage(page);
    const session = new PageSession(context, page, guard, deps);
    context.on("page", (popup) => {
      if (popup === page) return;
      session.popupsClosed += 1;
      popup.close().catch(() => undefined);
    });
    page.on("dialog", (dialog) => {
      session.dialogsDismissed += 1;
      dialog.dismiss().catch(() => undefined);
    });
    page.setDefaultTimeout(deps.config.navigationTimeoutMs);
    page.setDefaultNavigationTimeout(deps.config.navigationTimeoutMs);
    return session;
  }

  get browserAlive(): boolean {
    return !this.page.isClosed() && this.context.browser()?.isConnected() !== false;
  }

  /**
   * Navigate the session page to an already-authorised URL and verify every
   * observed hop and the resulting document. Throws a DiscoveryError.
   */
  async navigate(url: URL, timeoutMs: number): Promise<NavigationOutcome> {
    const { page, context } = this;
    const startedAt = Date.now();
    const previousUrl = page.url();
    const blockedNavigationsBefore = this.guard.topLevelBlockCount;
    let response: Response | null;
    try {
      response = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    } catch (error) {
      // A navigation interrupted by a dying browser reports ERR_ABORTED, sometimes before
      // the disconnect event is delivered: give liveness a short window to settle.
      if (error instanceof Error && /ERR_ABORTED|closed/i.test(error.message)) {
        await waitForTeardown(context, page, 500);
      }
      if (!this.browserAlive) throw new DiscoveryError("BROWSER_FAILURE", { cause: error });
      throw this.mapNavigationError(error, url, startedAt, this.guard.topLevelBlockCount > blockedNavigationsBefore);
    }

    if (!response) {
      // Playwright returns null for same-document navigations (hash change, history API).
      const current = safeParseUrl(page.url());
      if (current && previousUrl !== "about:blank" && sameDocumentTarget(current, url)) {
        this.assertDocumentAuthorised(url, current, null, startedAt);
        return { httpStatus: null, redirectChain: [], sameDocument: true };
      }
      // The guard cancels unauthorised redirect hops (answering 204), which also yields no document.
      if (this.guard.topLevelBlockCount > blockedNavigationsBefore) {
        throw new DiscoveryError("REDIRECT_NOT_AUTHORISED");
      }
      const denial = this.deps.egressProxy.latestPolicyDenialSince(startedAt);
      if (denial) throw denialToError(denial, url);
      throw new DiscoveryError("TARGET_UNREACHABLE", { message: "The website returned no document." });
    }

    const redirectChain = collectRedirectChain(response.request());
    this.assertDocumentAuthorised(url, new URL(response.url()), response, startedAt);
    for (const hop of redirectChain) this.assertDocumentAuthorised(url, new URL(hop), null, startedAt);
    return { httpStatus: response.status(), redirectChain, sameDocument: false };
  }

  /** Wait for rendering to settle, then extract the current state read-only. */
  async observe(options: {
    requestedUrl: string;
    httpStatus: number | null;
    redirectChain: string[];
    skipReadinessWait?: boolean;
    readiness?: ReadinessOptions;
  }): Promise<ObservedState> {
    const { config } = this.deps;
    const stable = options.skipReadinessWait
      ? true
      : (await waitForPageReadiness(this.page, options.readiness ?? config.readiness)).stable;
    const raw = await captureRawExtraction(this.page, config.extraction);
    const observedAt = new Date().toISOString();

    // pushState can only stay same-origin, but verify the URL actually extracted from.
    const extractedUrl = safeParseUrl(raw.url) ?? new URL(this.page.url());
    this.assertDocumentAuthorised(new URL(options.requestedUrl), extractedUrl, null, Date.now());

    const sanitizer = new Sanitizer();
    const sourceUrl = sanitizer.url(extractedUrl.href) ?? extractedUrl.origin;
    const isInternal = (candidate: URL) =>
      evaluateRequestTarget(candidate, config.policy, { requireAuthorisedDomain: true }).allowed;
    const observations = buildObservations(raw, {
      sourceUrl,
      observedAt,
      sanitizer,
      isInternal,
      navigationLimits: config.navigation
    });
    const redirectChain = options.redirectChain.map((hop) => sanitizer.url(hop) ?? new URL(hop).origin);

    return {
      raw,
      observations,
      sanitizer,
      extractedUrl,
      sourceUrl,
      observedAt,
      stable,
      pageCapture: {
        observationId: `obs_${randomUUID()}`,
        type: "page_capture",
        requestedUrl: options.requestedUrl,
        url: sourceUrl,
        httpStatus: options.httpStatus,
        redirectChain,
        capturedAt: observedAt,
        browser: { name: "chromium", version: this.context.browser()?.version() ?? "unknown" },
        viewport: VIEWPORT,
        domNodesScanned: raw.stats.nodesScanned,
        domScanTruncated: raw.stats.scanTruncated,
        shadowRootsScanned: raw.stats.shadowRoots,
        contentDigest: `sha256:${createHash("sha256").update(JSON.stringify(raw)).digest("hex")}`
      }
    };
  }

  /** Warnings about what the guard and page listeners intercepted so far. */
  interceptionWarnings(): DiscoveryWarning[] {
    const warnings: DiscoveryWarning[] = [];
    const summary = this.guard.summary;
    if (summary.blockedTopLevelNavigations.length > 0) {
      warnings.push({
        code: "NAVIGATION_BLOCKED",
        message: "The page attempted to navigate to an unauthorised destination; the navigation was blocked.",
        details: { destinations: summary.blockedTopLevelNavigations.map((n) => n.url) }
      });
    }
    const mutations = summary.byReason.mutation_method ?? 0;
    const interactionNavigations = summary.byReason.interaction_navigation ?? 0;
    const subresourceBlocks =
      summary.total - summary.blockedTopLevelNavigations.length - mutations - interactionNavigations;
    if (subresourceBlocks > 0) {
      warnings.push({
        code: "REQUESTS_BLOCKED",
        message: "Some page requests were blocked by the discovery network policy.",
        details: {
          count: subresourceBlocks,
          reasons: Object.keys(summary.byReason).filter(
            (reason) => reason !== "mutation_method" && reason !== "interaction_navigation"
          ),
          sampleHosts: summary.sampleHosts
        }
      });
    }
    if (mutations > 0) {
      warnings.push({
        code: "MUTATION_REQUESTS_BLOCKED",
        message: "Requests using state-changing HTTP methods were blocked during exploration.",
        details: {
          count: mutations,
          requests: summary.blockedMutations.map((m) => `${m.method} ${m.url}`)
        }
      });
    }
    if (this.popupsClosed > 0) {
      warnings.push({ code: "POPUP_BLOCKED", message: "Pop-up windows opened by the page were closed.", details: { count: this.popupsClosed } });
    }
    if (this.dialogsDismissed > 0) {
      warnings.push({ code: "DIALOG_DISMISSED", message: "JavaScript dialogs raised by the page were dismissed.", details: { count: this.dialogsDismissed } });
    }
    return warnings;
  }

  /**
   * Post-navigation verification of the document URL (and each redirect hop).
   * Required because Playwright route handlers do not see redirect hops; the
   * egress proxy is the primary enforcement and this check confirms it.
   */
  private assertDocumentAuthorised(requested: URL, documentUrl: URL, response: Response | null, sinceMs: number): void {
    if (response && response.headers()["x-metamate-egress"] === "denied") {
      const denial = this.deps.egressProxy.findDenial(documentUrl.hostname, effectivePort(documentUrl), sinceMs);
      if (denial) throw denialToError(denial, requested);
    }
    const decision = evaluateRequestTarget(documentUrl, this.deps.config.policy, { requireAuthorisedDomain: true });
    if (decision.allowed) return;
    if (decision.reason === "blocked_ip" || decision.reason === "reserved_hostname") {
      throw new DiscoveryError("DESTINATION_BLOCKED", { message: "The site redirected to a blocked network address." });
    }
    throw new DiscoveryError("REDIRECT_NOT_AUTHORISED");
  }

  private mapNavigationError(error: unknown, url: URL, sinceMs: number, guardBlockedNavigation: boolean): DiscoveryError {
    if (isDiscoveryError(error)) return error;
    const message = error instanceof Error ? error.message : String(error);
    const name = error instanceof Error ? error.name : "";
    const networkError = /net::(ERR_[A-Z_]+)/.exec(message)?.[1];

    if (name === "TimeoutError" || /Timeout \d+ms exceeded/i.test(message)) {
      return new DiscoveryError("NAVIGATION_TIMEOUT", { cause: error });
    }
    if (networkError === "ERR_BLOCKED_BY_CLIENT" && guardBlockedNavigation) {
      return new DiscoveryError("REDIRECT_NOT_AUTHORISED", { cause: error });
    }
    // An unauthorised redirect hop can surface as an error page replacing the
    // navigation; attribute it to the policy decision, which is not retriable.
    if (/chrome-error:\/\//.test(message) || guardBlockedNavigation) {
      if (guardBlockedNavigation) return new DiscoveryError("REDIRECT_NOT_AUTHORISED", { cause: error });
      const denial = this.deps.egressProxy.latestPolicyDenialSince(sinceMs);
      if (denial) return denialToError(denial, url);
    }
    if (networkError === "ERR_TUNNEL_CONNECTION_FAILED" || networkError === "ERR_PROXY_CONNECTION_FAILED") {
      const denial =
        this.deps.egressProxy.findDenial(url.hostname, effectivePort(url), sinceMs) ??
        this.deps.egressProxy.latestPolicyDenialSince(sinceMs);
      if (denial) return denialToError(denial, url);
      return new DiscoveryError("TARGET_UNREACHABLE", { cause: error, details: { networkError } });
    }
    if (networkError && /^ERR_(CERT|SSL)_/.test(networkError)) {
      return new DiscoveryError("TARGET_UNREACHABLE", {
        message: "The website's TLS certificate or connection could not be verified.",
        details: { networkError },
        cause: error
      });
    }
    if (networkError === "ERR_ABORTED") {
      return new DiscoveryError("TARGET_UNREACHABLE", {
        message: "The navigation was aborted (the URL may point to a download rather than a page).",
        details: { networkError },
        cause: error
      });
    }
    if (networkError && UNREACHABLE_NETWORK_ERRORS.has(networkError)) {
      return new DiscoveryError("TARGET_UNREACHABLE", { details: { networkError }, cause: error });
    }
    if (/closed|crash|disconnected/i.test(message)) {
      return new DiscoveryError("BROWSER_FAILURE", { cause: error });
    }
    return new DiscoveryError("TARGET_UNREACHABLE", {
      cause: error,
      ...(networkError ? { details: { networkError } } : {})
    });
  }
}

/** Warnings derived from one observed state (stability, frames, truncation, redaction). */
export function observationWarnings(state: ObservedState): DiscoveryWarning[] {
  const { raw, observations } = state;
  const warnings: DiscoveryWarning[] = [];
  if (raw.stats.iframes > 0) {
    warnings.push({ code: "IFRAMES_NOT_EXPLORED", message: "Embedded frames were detected but not explored.", details: { count: raw.stats.iframes } });
  }
  if (!state.stable) {
    warnings.push({ code: "PAGE_NOT_STABLE", message: "The page was still changing when it was observed; some dynamic content may be missing." });
  }
  const truncated = [
    ...raw.truncatedKinds,
    ...(raw.stats.scanTruncated ? ["dom-nodes"] : []),
    ...(raw.stats.anchorsTruncated ? ["anchors"] : []),
    ...(observations.navigation.targetsTruncated ? ["navigation-targets"] : []),
    ...(observations.navigation.externalLinksTruncated ? ["external-links"] : [])
  ];
  if (truncated.length > 0) {
    warnings.push({ code: "EXTRACTION_LIMIT_REACHED", message: "Extraction limits were reached; results are truncated.", details: { limits: truncated } });
  }
  return warnings;
}

function denialToError(denial: EgressDenialRecord, requested: URL): DiscoveryError {
  if (denial.reason === "blocked_ip" || denial.reason === "reserved_hostname") {
    return new DiscoveryError("DESTINATION_BLOCKED");
  }
  if (POLICY_DENIAL_REASONS.has(denial.reason)) {
    return normaliseHostname(requested.hostname) === denial.host
      ? new DiscoveryError("DOMAIN_NOT_AUTHORISED")
      : new DiscoveryError("REDIRECT_NOT_AUTHORISED");
  }
  return new DiscoveryError("TARGET_UNREACHABLE", { details: { reason: denial.reason } });
}

/** True when `current` is the document `target` points to (fragment-only difference allowed). */
function sameDocumentTarget(current: URL, target: URL): boolean {
  const a = new URL(current.href);
  const b = new URL(target.href);
  return a.href === b.href || (a.origin === b.origin && a.pathname === b.pathname && a.search === b.search);
}

/** Resolves when the page closes or the browser disconnects, or after `timeoutMs`. */
function waitForTeardown(context: BrowserContext, page: Page, timeoutMs: number): Promise<void> {
  const browser = context.browser();
  if (page.isClosed() || browser?.isConnected() === false) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      page.off("close", done);
      browser?.off("disconnected", done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    page.once("close", done);
    browser?.once("disconnected", done);
  });
}

function collectRedirectChain(finalRequest: Request): string[] {
  const chain: string[] = [];
  let current = finalRequest.redirectedFrom();
  while (current && chain.length < 20) {
    chain.unshift(current.url());
    current = current.redirectedFrom();
  }
  return chain;
}

export function safeParseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export function toDiscoveryError(error: unknown): DiscoveryError {
  if (isDiscoveryError(error)) return error;
  const message = error instanceof Error ? error.message : "";
  if (/Target page, context or browser has been closed|Browser has been closed|browser.*disconnected/i.test(message)) {
    return new DiscoveryError("BROWSER_FAILURE", { cause: error });
  }
  return new DiscoveryError("INTERNAL_ERROR", { cause: error });
}

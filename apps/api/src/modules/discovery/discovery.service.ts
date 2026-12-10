import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { BrowserContext } from "playwright";
import type { BrowserManager } from "./browser/browser-manager.js";
import type { DiscoveryConfig } from "./discovery.config.js";
import { DiscoveryError } from "./discovery.errors.js";
import type { DiscoveryResult, DiscoveryWarning } from "./discovery.types.js";
import { assessPage } from "./extraction/page-classifier.js";
import type { HostResolver } from "./security/dns-guard.js";
import type { EgressProxy } from "./security/egress-proxy.js";
import { observationWarnings, PageSession, preflightTarget, toDiscoveryError } from "./session/page-session.js";

export interface DiscoveryServiceDependencies {
  config: DiscoveryConfig;
  browserManager: BrowserManager;
  egressProxy: EgressProxy;
  resolver: HostResolver;
}

/**
 * Single-page discovery (Phase 1): validate -> resolve -> isolated browser
 * context -> guarded navigation -> readiness -> read-only extraction ->
 * classification -> evidence-backed result. No forms are submitted and no
 * element is clicked.
 */
export class DiscoveryService {
  constructor(private readonly deps: DiscoveryServiceDependencies) {}

  async discover(rawUrl: string): Promise<DiscoveryResult> {
    const sessionId = randomUUID();
    const startedAt = new Date();
    const started = performance.now();
    try {
      const url = await preflightTarget(rawUrl, this.deps.config.policy, this.deps.resolver);
      return await this.deps.browserManager.withSession(
        { deadlineMs: this.deps.config.sessionTimeoutMs },
        (context) => this.discoverPage(context, url, sessionId, startedAt, started)
      );
    } catch (error) {
      const discoveryError = toDiscoveryError(error);
      discoveryError.sessionId = sessionId;
      discoveryError.durationMs = Math.round(performance.now() - started);
      throw discoveryError;
    }
  }

  private async discoverPage(
    context: BrowserContext,
    url: URL,
    sessionId: string,
    startedAt: Date,
    started: number
  ): Promise<DiscoveryResult> {
    const { config } = this.deps;
    const session = await PageSession.open(context, this.deps);
    const navigation = await session.navigate(url, config.navigationTimeoutMs);
    if (navigation.httpStatus === null) {
      throw new DiscoveryError("TARGET_UNREACHABLE", { message: "The website returned no document." });
    }
    const state = await session.observe({
      requestedUrl: url.href,
      httpStatus: navigation.httpStatus,
      redirectChain: navigation.redirectChain
    });
    const { raw, observations, sanitizer } = state;

    const assessment = assessPage({
      raw,
      httpStatus: navigation.httpStatus,
      finalUrl: state.extractedUrl,
      visibleInteractiveCount: observations.visibleInteractiveCount,
      visiblePasswordFields: observations.visiblePasswordFields,
      internalTargetCount: observations.navigation.targets.length
    });

    const warnings: DiscoveryWarning[] = [
      ...assessment.warnings,
      ...session.interceptionWarnings(),
      ...observationWarnings(state)
    ];
    if (observations.navigation.targets.length === 0) {
      warnings.push({ code: "NO_NAVIGATION_TARGETS", message: "No internal navigation targets were found on the page." });
    }

    const title = sanitizer.text(raw.title, 300);
    const metaDescription = sanitizer.text(raw.metaDescription, 500);
    const language = sanitizer.text(raw.language, 35);
    if (sanitizer.redactions > 0) {
      warnings.push({
        code: "CONTENT_REDACTED",
        message: "Values that resemble secrets or credentials were redacted from the observations.",
        details: { count: sanitizer.redactions }
      });
    }

    return {
      sessionId,
      status: assessment.partial || raw.stats.scanTruncated ? "partial" : "completed",
      productUrl: url.href,
      page: {
        requestedUrl: url.href,
        finalUrl: state.sourceUrl,
        title,
        metaDescription,
        language,
        httpStatus: navigation.httpStatus,
        redirectChain: state.pageCapture.redirectChain,
        headings: observations.headings,
        tables: observations.tables,
        dialogs: observations.dialogs,
        ariaRoles: observations.ariaRoles
      },
      navigation: {
        menus: observations.menus,
        targets: observations.navigation.targets,
        externalLinks: observations.navigation.externalLinks
      },
      interactiveElements: {
        links: observations.links.filter((link) => link.visible),
        buttons: observations.buttons.filter((button) => button.visible),
        inputs: observations.inputs,
        selects: observations.selects,
        tabLists: observations.tabLists,
        tabs: observations.tabs,
        menuItems: observations.menuItems
      },
      forms: observations.forms,
      evidence: {
        pageCapture: state.pageCapture,
        observations: observations.evidence
      },
      warnings,
      startedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: Math.round(performance.now() - started)
    };
  }
}

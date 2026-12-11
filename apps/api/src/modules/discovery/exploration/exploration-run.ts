import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { BrowserContext, Locator, Page } from "playwright";
import type { DiscoveryConfig, ExplorationBudget, ReadinessOptions } from "../discovery.config.js";
import { DiscoveryError } from "../discovery.errors.js";
import { signInToProduct, type SignInCredentials } from "../auth/sign-in.js";
import type {
  DiscoveryWarning,
  EvidenceRecord,
  LocatorCandidate,
  ObservationBase,
  PageCaptureEvidence
} from "../discovery.types.js";
import { DOM_STABILITY_SCRIPT } from "../extraction/browser-scripts.js";
import { evaluateInIsolatedWorld } from "../extraction/isolated-evaluator.js";
import { assessPage } from "../extraction/page-classifier.js";
import type { EgressProxy } from "../security/egress-proxy.js";
import {
  observationWarnings,
  PageSession,
  toDiscoveryError,
  type ObservedState
} from "../session/page-session.js";
import type {
  ExplorationResult,
  ExplorationTarget,
  ExploredPage,
  ExploredState,
  InteractionAction,
  InteractionRecord,
  StateSnapshot,
  StopReason
} from "./exploration.types.js";
import { GraphBuilder } from "./graph-builder.js";
import {
  evaluateInteraction,
  evaluateNavigationTarget,
  type InteractionCandidate
} from "./safety-policy.js";
import { fingerprintState, shortHash, urlKey, urlPattern } from "./state-fingerprint.js";

/**
 * One bounded, breadth-first exploration inside a single isolated browser
 * context.
 *
 *  queue  -> guarded navigation -> observe -> fingerprint -> (new state?)
 *         -> enqueue internal targets (safety + depth + pattern checks)
 *         -> safe interactions (tabs / disclosures) -> more states
 *
 * Budgets: pages (navigation attempts), depth, wall-clock time, interactions
 * per page, retries per target. A failed page is recorded and exploration
 * continues; results are only discarded when not even the starting page could
 * be observed.
 */

const MIN_TIME_FOR_PAGE_MS = 3_000;
const MIN_TIME_FOR_INTERACTION_MS = 2_500;
const MAX_BLOCKED_RECORDS_PER_STATE = 25;
const MAX_ALIAS_URLS = 20;

export interface ExplorationRunDependencies {
  config: DiscoveryConfig;
  egressProxy: EgressProxy;
}

export interface ExplorationRunOptions {
  sessionId: string;
  startUrl: URL;
  budget: ExplorationBudget;
  clamped: string[];
  startedAt: Date;
  startedPerf: number;
  signal?: AbortSignal;
  /** Demo-account credentials: sign in once before exploring (auth/sign-in.ts). Never recorded. */
  signIn?: SignInCredentials;
}

const SIGN_IN_TIMEOUT_MS = 15_000;

interface QueueEntry {
  key: string;
  target: ExplorationTarget;
  visible: boolean;
  order: number;
}

interface CurrentState {
  state: ExploredState;
  observed: ObservedState;
}

type NavigationTargetObservation = ObservedState["observations"]["navigation"]["targets"][number];

class WarningCollector {
  private readonly byCode = new Map<string, DiscoveryWarning>();

  add(warning: DiscoveryWarning): void {
    const existing = this.byCode.get(warning.code);
    if (!existing) {
      this.byCode.set(warning.code, { ...warning, details: { ...(warning.details ?? {}) } });
      return;
    }
    const details = existing.details ?? (existing.details = {});
    details.occurrences = (typeof details.occurrences === "number" ? details.occurrences : 1) + 1;
  }

  list(): DiscoveryWarning[] {
    return [...this.byCode.values()].map((warning) =>
      warning.details && Object.keys(warning.details).length === 0 ? { code: warning.code, message: warning.message } : warning
    );
  }
}

export class ExplorationRun {
  private session!: PageSession;
  private readonly queue: QueueEntry[] = [];
  private order = 0;
  private readonly targets = new Map<string, ExplorationTarget>();
  private readonly visited = new Map<string, string>(); // url key -> pageId
  private readonly patternCounts = new Map<string, number>();
  private readonly pages: ExploredPage[] = [];
  private readonly statesByFingerprint = new Map<string, ExploredState>();
  private readonly statesById = new Map<string, ExploredState>();
  private readonly snapshots = new Map<string, StateSnapshot>();
  private readonly interactions: InteractionRecord[] = [];
  private readonly pageCaptures = new Map<string, PageCaptureEvidence>();
  private readonly evidence = new Map<string, EvidenceRecord>();
  private readonly warnings = new WarningCollector();
  private readonly graph: GraphBuilder;
  private readonly deadline: number;
  private navigationAttempts = 0;
  private duplicateStates = 0;
  private maxDepthReached = 0;
  private redactions = 0;
  private browserFailed = false;
  private startError: DiscoveryError | null = null;
  private startAuthWall = false;

  constructor(
    private readonly deps: ExplorationRunDependencies,
    private readonly options: ExplorationRunOptions
  ) {
    this.graph = new GraphBuilder(deps.config.exploration.maxGraphElementNodes);
    this.deadline = Date.now() + options.budget.timeoutMs;
  }

  async run(context: BrowserContext): Promise<ExplorationResult> {
    this.session = await PageSession.open(context, this.deps, { blockMutatingMethods: true });
    if (this.options.signIn) await this.signIn(this.options.signIn);
    this.enqueueStart();

    let stopReason: StopReason = "queue_exhausted";
    for (;;) {
      if (this.options.signal?.aborted) {
        stopReason = "cancelled";
        break;
      }
      if (this.browserFailed) {
        stopReason = "browser_failure";
        break;
      }
      const entry = this.peek();
      if (!entry) break;
      if (entry.target.attempts === 0 && this.navigationAttempts >= this.options.budget.maxPages) {
        stopReason = "page_budget_exhausted";
        break;
      }
      if (this.remaining() < MIN_TIME_FOR_PAGE_MS) {
        stopReason = "time_budget_exhausted";
        break;
      }
      this.queue.splice(this.queue.indexOf(entry), 1);
      await this.process(entry);
    }
    if (this.browserFailed) stopReason = "browser_failure";
    return this.buildResult(stopReason);
  }

  /** Where the demo account signed in, once it has (the agent signs in there again for the live demo). */
  loginUrl: string | null = null;

  /**
   * Signs in with the demo account, then explores from where the product landed (same origin only).
   * The session's cookies carry the sign-in for every later page.
   */
  private async signIn(credentials: SignInCredentials): Promise<void> {
    const start = this.options.startUrl;
    const timeout = Math.max(2_000, Math.min(SIGN_IN_TIMEOUT_MS, this.remaining() - 5_000));
    await this.session.navigate(start, timeout);
    const outcome = await signInToProduct(this.session.page, this.session.guard, credentials, timeout);
    if (!outcome.ok) {
      throw new DiscoveryError("SIGN_IN_FAILED", { details: { reason: outcome.reason } });
    }
    this.loginUrl = outcome.loginUrl;
    try {
      const landing = new URL(outcome.landingUrl);
      if (landing.origin === start.origin && landing.href !== outcome.loginUrl) {
        landing.hash = "";
        this.options.startUrl = landing;
      }
    } catch {
      // keep the original start URL
    }
  }

  /* ----------------------------------------------------------------------- */
  /* Queue                                                                    */
  /* ----------------------------------------------------------------------- */

  private remaining(): number {
    return this.deadline - Date.now();
  }

  /** Breadth-first: lowest depth first, then primary navigation, then visible links, then discovery order. */
  private peek(): QueueEntry | undefined {
    let best: QueueEntry | undefined;
    for (const entry of this.queue) {
      if (!best || compareEntries(entry, best) < 0) best = entry;
    }
    return best;
  }

  private push(key: string, target: ExplorationTarget, visible: boolean): void {
    this.queue.push({ key, target, visible, order: this.order++ });
  }

  private enqueueStart(): void {
    const key = urlKey(this.options.startUrl);
    const target: ExplorationTarget = {
      targetId: `tgt_${randomUUID()}`,
      url: key,
      depth: 0,
      labels: [],
      inNavigationMenu: true,
      discoveredFromStateId: null,
      sourceObservationIds: [],
      attempts: 0,
      status: "pending"
    };
    this.targets.set(key, target);
    this.patternCounts.set(urlPattern(new URL(key)), 1);
    this.push(key, target, true);
  }

  /* ----------------------------------------------------------------------- */
  /* Page processing                                                          */
  /* ----------------------------------------------------------------------- */

  private boundedReadiness(): ReadinessOptions {
    const base = this.deps.config.readiness;
    const share = Math.max(500, Math.floor(this.remaining() / 4));
    return {
      loadTimeoutMs: Math.min(base.loadTimeoutMs, share),
      networkIdleTimeoutMs: Math.min(base.networkIdleTimeoutMs, share),
      quietMs: base.quietMs,
      maxStabilityWaitMs: Math.min(base.maxStabilityWaitMs, share)
    };
  }

  private async process(entry: QueueEntry): Promise<void> {
    const { target } = entry;
    target.attempts += 1;
    if (target.attempts === 1) this.navigationAttempts += 1;
    const url = new URL(target.url);
    const navigationTimeout = Math.max(1_000, Math.min(this.deps.config.navigationTimeoutMs, this.remaining() - 2_000));

    let navigation;
    try {
      navigation = await this.session.navigate(url, navigationTimeout);
    } catch (error) {
      this.handleFailure(entry, toDiscoveryError(error), true);
      return;
    }

    let observed: ObservedState;
    try {
      observed = await this.session.observe({
        requestedUrl: url.href,
        httpStatus: navigation.httpStatus,
        redirectChain: navigation.redirectChain,
        readiness: this.boundedReadiness()
      });
    } catch (error) {
      this.handleFailure(entry, toDiscoveryError(error), false);
      return;
    }
    this.redactions += observed.sanitizer.redactions;

    let assessment;
    try {
      assessment = assessPage({
        raw: observed.raw,
        httpStatus: navigation.httpStatus,
        finalUrl: observed.extractedUrl,
        visibleInteractiveCount: observed.observations.visibleInteractiveCount,
        visiblePasswordFields: observed.observations.visiblePasswordFields,
        internalTargetCount: observed.observations.navigation.targets.length
      });
    } catch (error) {
      this.recordCapture(observed);
      this.handleFailure(entry, toDiscoveryError(error), false, observed.pageCapture.observationId);
      return;
    }

    const pageId = pageIdFor(entry.key);
    const finalKey = urlKey(observed.extractedUrl);
    const alreadyVisitedPage = this.visited.get(finalKey);
    if (alreadyVisitedPage && finalKey !== entry.key) {
      // Redirected (or client-routed) to a page explored before: reuse it.
      this.recordCapture(observed);
      const existing = this.pages.find((p) => p.pageId === alreadyVisitedPage);
      target.status = "completed";
      target.pageId = alreadyVisitedPage;
      target.httpStatus = navigation.httpStatus;
      if (existing) target.duplicateOfStateId = existing.stateId;
      this.duplicateStates += 1;
      this.graph.addNode(pageId, "application_page", observed.raw.title || entry.key, {
        url: entry.key,
        status: "redirected",
        redirectsToPageId: alreadyVisitedPage
      }, [observed.pageCapture.observationId]);
      return;
    }
    this.visited.set(entry.key, pageId);
    this.visited.set(finalKey, pageId);

    const authWall = assessment.partial && assessment.warnings.some((w) => w.code === "AUTHENTICATION_REQUIRED");
    if (target.depth === 0 && authWall) this.startAuthWall = true;
    for (const warning of assessment.warnings) this.warnings.add(warning);
    for (const warning of observationWarnings(observed)) this.warnings.add(warning);

    const { state, isNew } = this.registerState(observed, {
      trigger: "navigation",
      pageId,
      parentStateId: null,
      viaInteractionId: null,
      authenticationWall: authWall
    });
    if (!isNew) {
      this.duplicateStates += 1;
      if (state.url !== observed.sourceUrl && state.aliasUrls.length < MAX_ALIAS_URLS) state.aliasUrls.push(observed.sourceUrl);
    }

    const title = observed.sanitizer.text(observed.raw.title, 300);
    this.pages.push({
      pageId,
      url: observed.sourceUrl,
      depth: target.depth,
      title,
      httpStatus: navigation.httpStatus,
      sameDocumentNavigation: navigation.sameDocument,
      redirectChain: observed.pageCapture.redirectChain,
      stateId: state.stateId,
      pageCaptureObservationId: observed.pageCapture.observationId,
      targetId: target.targetId
    });
    this.graph.addNode(pageId, "application_page", title || observed.sourceUrl, {
      url: observed.sourceUrl,
      status: "visited",
      depth: target.depth,
      httpStatus: navigation.httpStatus
    }, [observed.pageCapture.observationId]);
    this.graph.addEdge("CONTAINS", pageId, state.stateId, { relation: "page_renders_state" }, [observed.pageCapture.observationId]);

    target.status = "completed";
    target.pageId = pageId;
    target.stateId = state.stateId;
    target.httpStatus = navigation.httpStatus;
    if (!isNew) target.duplicateOfStateId = state.stateId;
    this.maxDepthReached = Math.max(this.maxDepthReached, target.depth);

    if (isNew) {
      this.discoverTargets(state, observed, target.depth);
      await this.runInteractions({ state, observed }, pageId, target.depth);
    }
  }

  private handleFailure(entry: QueueEntry, error: DiscoveryError, retriable: boolean, evidenceId?: string): void {
    const { target } = entry;
    if (error.code === "BROWSER_FAILURE" || !this.session.browserAlive) {
      this.browserFailed = true;
    }
    const networkError = error.details?.networkError;
    const canRetry =
      retriable &&
      !this.browserFailed &&
      (error.code === "NAVIGATION_TIMEOUT" || (error.code === "TARGET_UNREACHABLE" && networkError !== "ERR_TOO_MANY_REDIRECTS")) &&
      target.attempts <= this.options.budget.maxRetries;
    if (canRetry) {
      this.push(entry.key, target, entry.visible);
      return;
    }
    target.status = "failed";
    target.errorCode = error.code;
    target.errorMessage = error.message;
    if (typeof error.details?.httpStatus === "number") target.httpStatus = error.details.httpStatus;
    if (target.depth === 0) this.startError = error;

    const pageId = pageIdFor(entry.key);
    const evidence = evidenceId ? [evidenceId] : target.sourceObservationIds;
    if (evidence.length > 0) {
      this.graph.addNode(pageId, "application_page", entry.key, {
        url: entry.key,
        status: "failed",
        errorCode: error.code
      }, evidence);
    }
  }

  /* ----------------------------------------------------------------------- */
  /* States and graph                                                         */
  /* ----------------------------------------------------------------------- */

  private recordCapture(observed: ObservedState): void {
    this.pageCaptures.set(observed.pageCapture.observationId, observed.pageCapture);
  }

  private registerState(
    observed: ObservedState,
    origin: {
      trigger: ExploredState["trigger"];
      pageId: string;
      parentStateId: string | null;
      viaInteractionId: string | null;
      authenticationWall: boolean;
    }
  ): { state: ExploredState; isNew: boolean } {
    const fingerprint = fingerprintState(observed.raw, observed.observations);
    const existing = this.statesByFingerprint.get(fingerprint);
    if (existing) {
      this.recordCapture(observed);
      return { state: existing, isNew: false };
    }
    const { observations, sanitizer } = observed;
    const state: ExploredState = {
      stateId: `state_${fingerprint}`,
      fingerprint,
      url: observed.sourceUrl,
      title: sanitizer.text(observed.raw.title, 300),
      trigger: origin.trigger,
      pageId: origin.pageId,
      parentStateId: origin.parentStateId,
      viaInteractionId: origin.viaInteractionId,
      headings: observations.headings.slice(0, 20).map((h) => `${"#".repeat(h.level)} ${h.accessibleName}`),
      summary: {
        links: observations.links.filter((l) => l.visible).length,
        buttons: observations.buttons.filter((b) => b.visible).length,
        inputs: observations.inputs.length,
        selects: observations.selects.length,
        forms: observations.forms.length,
        tabs: observations.tabs.length,
        navigationGroups: observations.menus.length,
        navigationTargets: observations.navigation.targets.length
      },
      aliasUrls: [],
      authenticationWall: origin.authenticationWall,
      pageCaptureObservationId: observed.pageCapture.observationId,
      observedAt: observed.observedAt
    };
    this.statesByFingerprint.set(fingerprint, state);
    this.statesById.set(state.stateId, state);
    this.recordCapture(observed);
    this.addStateToGraph(state, observed);
    this.snapshots.set(state.stateId, this.snapshotState(state, observed));
    return { state, isNew: true };
  }

  /** Server-internal semantic snapshots of every discovered state (not in the response). */
  get stateSnapshots(): StateSnapshot[] {
    return [...this.snapshots.values()];
  }

  private snapshotState(state: ExploredState, observed: ObservedState): StateSnapshot {
    const { observations: o, sanitizer } = observed;
    const cite = <T extends ObservationBase>(item: T): T => {
      this.addEvidence(item);
      return item;
    };
    const menuItemIds = new Set(o.menus.flatMap((m) => m.items.map((i) => i.observationId)));
    const locators: Record<string, LocatorCandidate[]> = {};
    for (const item of [...o.links, ...o.buttons, ...o.inputs, ...o.selects, ...o.tabs, ...o.menuItems, ...o.forms, ...o.tables]) {
      if (item.locatorCandidates.length > 0) locators[item.observationId] = item.locatorCandidates.slice(0, 3);
    }
    return {
      stateId: state.stateId,
      pageId: state.pageId,
      url: state.url,
      title: state.title,
      trigger: state.trigger,
      authenticationWall: state.authenticationWall,
      pageCaptureObservationId: state.pageCaptureObservationId,
      headings: o.headings.filter((h) => h.visible).slice(0, 30).map((h) => ({ id: cite(h).observationId, level: h.level, text: h.accessibleName })),
      navigation: o.menus.slice(0, 10).map((m) => ({
        id: cite(m).observationId,
        name: m.accessibleName,
        items: m.items.slice(0, 40).map((i) => ({ id: i.observationId, label: sanitizer.text(i.label, 80) }))
      })),
      buttons: o.buttons.filter((b) => b.visible).slice(0, 60).map((b) => ({
        id: cite(b).observationId,
        label: b.accessibleName,
        kind: b.formObservationId ? "form" : b.expanded !== null ? "toggle" : "action",
        disabled: b.disabled
      })),
      links: o.links.filter((l) => l.visible && !menuItemIds.has(l.observationId)).slice(0, 80).map((l) => ({
        id: cite(l).observationId,
        label: l.accessibleName,
        url: l.href,
        internal: l.isInternal
      })),
      fields: [
        ...o.inputs.slice(0, 60).map((i) => ({
          id: cite(i).observationId,
          label: i.accessibleName || i.placeholder || i.nameAttribute || "",
          type: i.inputType,
          required: i.required,
          sensitive: i.sensitive,
          formId: i.formObservationId
        })),
        ...o.selects.slice(0, 30).map((s) => ({
          id: cite(s).observationId,
          label: s.accessibleName || s.nameAttribute || "",
          type: "select",
          required: s.required,
          sensitive: false,
          formId: s.formObservationId,
          options: s.options.slice(0, 8).map((option) => option.label)
        }))
      ],
      forms: o.forms.slice(0, 20).map((f) => ({
        id: cite(f).observationId,
        name: f.accessibleName,
        method: f.method,
        fieldIds: f.fieldObservationIds,
        submitIds: f.submitButtonObservationIds
      })),
      tables: o.tables.slice(0, 20).map((t) => ({ id: cite(t).observationId, name: t.accessibleName, columns: t.columns.slice(0, 20), rowCount: t.rowCount })),
      tabs: o.tabs.slice(0, 30).map((t) => ({ id: cite(t).observationId, label: t.accessibleName, selected: t.selected })),
      dialogs: o.dialogs.filter((d) => d.open).slice(0, 10).map((d) => ({ id: cite(d).observationId, name: d.accessibleName })),
      description: sanitizer.text(observed.raw.metaDescription, 300),
      prose: observed.raw.proseSample.slice(0, 60).map((block) => sanitizer.text(block, 300)).filter(Boolean),
      locators
    };
  }

  private addEvidence(observation: ObservationBase): void {
    this.evidence.set(observation.observationId, {
      observationId: observation.observationId,
      elementType: observation.elementType,
      accessibleName: observation.accessibleName,
      sourceUrl: observation.sourceUrl,
      observedAt: observation.observedAt
    });
  }

  private addElementNode(observation: ObservationBase, stateId: string, extra: Record<string, string | boolean | null> = {}): boolean {
    const best = observation.locatorCandidates[0];
    const added = this.graph.addNode(observation.observationId, "interactive_element", observation.accessibleName || observation.tagName, {
      elementType: observation.elementType,
      role: observation.role,
      stateId,
      visible: observation.visible,
      locator: best ? best.playwright : null,
      ...extra
    }, [observation.observationId]);
    if (!added) return false;
    this.addEvidence(observation);
    this.graph.addEdge("OBSERVED_ON", observation.observationId, stateId, {}, [observation.observationId]);
    return true;
  }

  private addStateToGraph(state: ExploredState, observed: ObservedState): void {
    const { observations } = observed;
    this.graph.addNode(state.stateId, "application_state", state.title || state.url, {
      url: state.url,
      fingerprint: state.fingerprint,
      trigger: state.trigger,
      authenticationWall: state.authenticationWall
    }, [observed.pageCapture.observationId]);

    for (const link of observations.links.filter((l) => l.visible)) {
      this.addElementNode(link, state.stateId, { href: link.href, isInternal: link.isInternal });
    }
    for (const button of observations.buttons.filter((b) => b.visible)) {
      this.addElementNode(button, state.stateId, { expanded: button.expanded });
    }
    for (const tab of observations.tabs) this.addElementNode(tab, state.stateId, { selected: tab.selected });
    for (const item of observations.menuItems) this.addElementNode(item, state.stateId);
    for (const input of observations.inputs) this.addElementNode(input, state.stateId, { inputType: input.inputType, sensitive: input.sensitive });
    for (const select of observations.selects) this.addElementNode(select, state.stateId);
    for (const form of observations.forms) this.addElementNode(form, state.stateId, { method: form.method, action: form.action });

    for (const menu of observations.menus) {
      const added = this.graph.addNode(menu.observationId, "navigation_group", menu.accessibleName || menu.tagName, {
        stateId: state.stateId,
        role: menu.role,
        itemCount: menu.items.length
      }, [menu.observationId]);
      if (!added) continue;
      this.addEvidence(menu);
      this.graph.addEdge("CONTAINS", state.stateId, menu.observationId, { relation: "state_has_navigation_group" }, [menu.observationId]);
      for (const item of menu.items) {
        this.graph.addEdge("CONTAINS", menu.observationId, item.observationId, { relation: "group_has_item" }, [menu.observationId, item.observationId]);
      }
    }
    if (this.graph.truncated) {
      this.warnings.add({ code: "GRAPH_TRUNCATED", message: "The graph element-node limit was reached; some observed elements are not represented as nodes." });
    }
  }

  /** Records internal navigation targets observed on a state and queues the eligible ones. */
  private discoverTargets(state: ExploredState, observed: ObservedState, depth: number): void {
    for (const observedTarget of observed.observations.navigation.targets) {
      this.recordNavigationEdge(state, observed, observedTarget);
      const key = observedTarget.url;
      if (this.targets.has(key) || this.visited.has(key)) continue;

      const url = new URL(key);
      const target: ExplorationTarget = {
        targetId: `tgt_${randomUUID()}`,
        url: key,
        depth: depth + 1,
        labels: observedTarget.labels,
        inNavigationMenu: observedTarget.inNavigationMenu,
        discoveredFromStateId: state.stateId,
        sourceObservationIds: observedTarget.sourceObservationIds,
        attempts: 0,
        status: "pending"
      };
      this.targets.set(key, target);

      const decision = observedTarget.potentiallyStateChanging
        ? ({ allowed: false, reason: "unsafe_target" } as const)
        : evaluateNavigationTarget(url, observedTarget.labels, observedTarget.likelyDownload);
      if (!decision.allowed) {
        target.status = "skipped";
        target.skipReason = decision.reason;
        continue;
      }
      if (depth + 1 > this.options.budget.maxDepth) {
        target.status = "skipped";
        target.skipReason = "depth_limit";
        continue;
      }
      const pattern = urlPattern(url);
      const count = this.patternCounts.get(pattern) ?? 0;
      if (count >= this.deps.config.exploration.maxVisitsPerUrlPattern) {
        target.status = "skipped";
        target.skipReason = "url_pattern_limit";
        continue;
      }
      this.patternCounts.set(pattern, count + 1);
      this.push(key, target, observedTarget.visible);
    }
  }

  private recordNavigationEdge(state: ExploredState, observed: ObservedState, target: NavigationTargetObservation): void {
    const evidence = target.sourceObservationIds.length > 0 ? target.sourceObservationIds : [observed.pageCapture.observationId];
    // Hidden links (e.g. inside collapsed menus) are not element nodes; still publish their evidence.
    for (const id of target.sourceObservationIds) {
      const link = observed.observations.links.find((l) => l.observationId === id);
      if (link) this.addEvidence(link);
    }
    const pageId = pageIdFor(target.url);
    if (!this.graph.hasNode(pageId)) {
      this.graph.addNode(pageId, "application_page", target.labels[0] ?? target.url, { url: target.url, status: "discovered" }, evidence);
    }
    this.graph.addEdge("NAVIGATES_TO", state.stateId, pageId, {
      observed: true,
      labels: target.labels,
      inNavigationMenu: target.inNavigationMenu
    }, evidence);
  }

  /* ----------------------------------------------------------------------- */
  /* Safe interactions                                                        */
  /* ----------------------------------------------------------------------- */

  private interactionCandidates(observed: ObservedState): Array<{ observation: ObservationBase; candidate: InteractionCandidate }> {
    const { observations } = observed;
    const list: Array<{ observation: ObservationBase; candidate: InteractionCandidate; priority: number }> = [];
    for (const item of observations.menuItems) {
      list.push({ observation: item, priority: 0, candidate: toCandidate(item, "menuitem", item.formObservationId, item.expanded, null) });
    }
    for (const button of observations.buttons) {
      list.push({
        observation: button,
        priority: button.containerObservationId ? 0 : 2,
        candidate: toCandidate(button, "button", button.formObservationId, button.expanded, null)
      });
    }
    for (const tab of observations.tabs) {
      list.push({ observation: tab, priority: 1, candidate: toCandidate(tab, "tab", tab.formObservationId, null, tab.selected) });
    }
    return list
      .filter((entry) => entry.observation.visible)
      .sort((a, b) => a.priority - b.priority)
      .map(({ observation, candidate }) => ({ observation, candidate }));
  }

  private async runInteractions(start: CurrentState, pageId: string, depth: number): Promise<void> {
    const limit = this.options.budget.maxInteractionsPerPage;
    if (limit === 0) return;
    let current = start;
    let executed = 0;
    let blockedRecorded = 0;

    for (const { observation, candidate } of this.interactionCandidates(start.observed)) {
      if (this.options.signal?.aborted || this.browserFailed) return;
      const decision = evaluateInteraction(candidate);
      if (!decision.allowed) {
        if (decision.reason !== "already_selected" && decision.reason !== "already_expanded" &&
            blockedRecorded < MAX_BLOCKED_RECORDS_PER_STATE) {
          blockedRecorded += 1;
          this.interactions.push(this.interactionRecord(current.state.stateId, observation, {
            decision: "blocked",
            action: null,
            reason: decision.reason
          }));
        }
        continue;
      }
      if (executed >= limit || this.remaining() < MIN_TIME_FOR_INTERACTION_MS) break;
      executed += 1;
      const next = await this.executeInteraction(current, observation, candidate, decision.action, decision.locator, pageId, depth);
      if (next) current = next;
    }
  }

  private interactionRecord(
    stateId: string,
    observation: ObservationBase,
    fields: Partial<InteractionRecord> & Pick<InteractionRecord, "decision" | "action" | "reason">
  ): InteractionRecord {
    return {
      interactionId: `int_${randomUUID()}`,
      stateId,
      elementObservationId: observation.observationId,
      elementType: observation.elementType,
      elementLabel: observation.accessibleName,
      resultStateId: null,
      stateChanged: false,
      effectObserved: null,
      urlChanged: false,
      navigationAttemptsBlocked: 0,
      mutationRequestsBlocked: 0,
      observedAt: new Date().toISOString(),
      ...fields
    };
  }

  private async executeInteraction(
    current: CurrentState,
    observation: ObservationBase,
    candidate: InteractionCandidate,
    action: InteractionAction,
    locatorCandidate: LocatorCandidate,
    pageId: string,
    depth: number
  ): Promise<CurrentState | null> {
    const { page, guard } = this.session;
    const record = this.interactionRecord(current.state.stateId, observation, { decision: "executed", action, reason: null });
    this.interactions.push(record);
    const fail = (reason: string) => {
      record.decision = "failed";
      record.reason = reason;
      return null;
    };

    const locator = toLocator(page, locatorCandidate);
    try {
      if ((await locator.count()) !== 1 || !(await locator.isVisible())) return fail("element_not_found");
      // Re-check the live element: the DOM may have changed since extraction.
      const live = await readAriaState(locator, candidate.tagName);
      if (action === "expand" && live.expanded !== false) return fail("state_changed_before_interaction");
      if (action === "switch_tab" && live.selected === true) return fail("state_changed_before_interaction");
      if (live.href !== null && candidate.tagName === "a") return fail("link_navigation");

      const urlBefore = page.url();
      const navigationsBefore = guard.interactionNavigationCount;
      const mutationsBefore = guard.mutationBlockCount;
      guard.setInteractionLock(true);
      try {
        await locator.click({ timeout: 3_000 });
        await evaluateInIsolatedWorld(page, DOM_STABILITY_SCRIPT, { quietMs: 300, maxMs: 2_000 }, 2_500).catch(() => undefined);
      } finally {
        guard.setInteractionLock(false);
      }
      record.navigationAttemptsBlocked = guard.interactionNavigationCount - navigationsBefore;
      record.mutationRequestsBlocked = guard.mutationBlockCount - mutationsBefore;

      const after = await readAriaState(locator, candidate.tagName).catch(() => null);
      record.effectObserved = after ? (action === "expand" ? after.expanded === true : after.selected === true) : null;

      const observed = await this.session.observe({
        requestedUrl: urlBefore,
        httpStatus: null,
        redirectChain: [],
        skipReadinessWait: true
      });
      this.redactions += observed.sanitizer.redactions;
      record.urlChanged = urlKey(observed.extractedUrl) !== urlKey(new URL(urlBefore));

      const { state, isNew } = this.registerState(observed, {
        trigger: "interaction",
        pageId,
        parentStateId: current.state.stateId,
        viaInteractionId: record.interactionId,
        authenticationWall: current.state.authenticationWall
      });
      record.resultStateId = state.stateId;
      record.stateChanged = state.stateId !== current.state.stateId;
      if (!record.stateChanged) return null;

      if (!isNew) this.duplicateStates += 1;
      this.graph.addEdge(action === "expand" ? "EXPANDS_TO" : "SWITCHES_TO", current.state.stateId, state.stateId, {
        interactionId: record.interactionId,
        elementObservationId: observation.observationId,
        elementLabel: observation.accessibleName,
        effectObserved: record.effectObserved
      }, [observation.observationId, record.interactionId, observed.pageCapture.observationId]);
      this.graph.addEdge("CONTAINS", pageId, state.stateId, { relation: "page_renders_state" }, [observed.pageCapture.observationId]);
      if (isNew) this.discoverTargets(state, observed, depth);
      return { state, observed };
    } catch (error) {
      guard.setInteractionLock(false);
      if (!this.session.browserAlive) {
        this.browserFailed = true;
        return fail("browser_failure");
      }
      const message = error instanceof Error ? error.message : "";
      return fail(/timeout/i.test(message) ? "click_timeout" : "interaction_error");
    }
  }

  /* ----------------------------------------------------------------------- */
  /* Result                                                                   */
  /* ----------------------------------------------------------------------- */

  private buildResult(stopReason: StopReason): ExplorationResult {
    if (this.statesById.size === 0) {
      throw this.startError ?? (this.browserFailed ? new DiscoveryError("BROWSER_FAILURE") : new DiscoveryError("TARGET_UNREACHABLE"));
    }

    const all = [...this.targets.values()];
    const pending = all.filter((t) => t.status === "pending");
    const completed = all.filter((t) => t.status === "completed");
    const failed = all.filter((t) => t.status === "failed");
    const skipped = all.filter((t) => t.status === "skipped");

    // Distinguish observed links from navigation that was actually executed.
    const targetByPage = new Map<string, ExplorationTarget>();
    for (const target of all) targetByPage.set(pageIdFor(target.url), target);
    for (const edge of this.graph.edgesOfType("NAVIGATES_TO")) {
      const target = targetByPage.get(edge.target);
      edge.properties.navigationExecuted = target?.status === "completed";
      edge.properties.targetStatus = target?.status ?? "not_queued";
      edge.properties.firstDiscoveredHere = target?.discoveredFromStateId === edge.source;
      if (target?.skipReason) edge.properties.skipReason = target.skipReason;
    }
    for (const target of [...pending, ...skipped]) {
      const node = this.graph.getNode(pageIdFor(target.url));
      if (node && node.properties.status === "discovered") {
        node.properties.status = target.status === "skipped" ? `skipped:${target.skipReason}` : "pending";
      }
    }

    for (const warning of this.session.interceptionWarnings()) this.warnings.add(warning);
    if (this.options.clamped.length > 0) {
      this.warnings.add({
        code: "BUDGET_CLAMPED",
        message: "Some requested budget values exceeded server limits and were lowered.",
        details: { options: this.options.clamped }
      });
    }
    if (failed.length > 0) {
      this.warnings.add({
        code: "NAVIGATION_FAILED",
        message: "Some navigation targets could not be explored; results from other pages were kept.",
        details: { count: failed.length }
      });
    }
    if (this.redactions > 0) {
      this.warnings.add({
        code: "CONTENT_REDACTED",
        message: "Values that resemble secrets or credentials were redacted from the observations.",
        details: { count: this.redactions }
      });
    }

    let status: ExplorationResult["session"]["status"];
    if (this.startAuthWall) status = "authentication_required";
    else if ((stopReason === "page_budget_exhausted" || stopReason === "time_budget_exhausted") && pending.length > 0) status = "budget_exhausted";
    else if (failed.length > 0 || stopReason === "browser_failure" || stopReason === "cancelled") status = "partial";
    else status = "completed";

    const states = [...this.statesById.values()];
    const executedInteractions = this.interactions.filter((i) => i.decision === "executed").length;
    const discoveredTargets = all.length;
    const completedAt = new Date();

    return {
      session: {
        sessionId: this.options.sessionId,
        startUrl: this.options.startUrl.href,
        status,
        stopReason,
        startedAt: this.options.startedAt.toISOString(),
        completedAt: completedAt.toISOString(),
        durationMs: Math.round(performance.now() - this.options.startedPerf),
        budget: {
          effective: this.options.budget,
          serverLimits: this.deps.config.exploration.limits,
          clamped: this.options.clamped
        }
      },
      pages: this.pages,
      states,
      targets: { pending, completed, failed, skipped },
      interactions: this.interactions,
      graph: this.graph.build(),
      evidence: {
        pageCaptures: [...this.pageCaptures.values()],
        observations: [...this.evidence.values()]
      },
      warnings: this.warnings.list(),
      coverage: {
        pagesVisited: this.pages.length,
        navigationAttempts: this.navigationAttempts,
        statesDiscovered: states.length,
        statesFromNavigation: states.filter((s) => s.trigger === "navigation").length,
        statesFromInteraction: states.filter((s) => s.trigger === "interaction").length,
        duplicateStatesDetected: this.duplicateStates,
        targetsDiscovered: discoveredTargets,
        targetsCompleted: completed.length,
        targetsFailed: failed.length,
        targetsPending: pending.length,
        targetsSkipped: skipped.length,
        interactionsExecuted: executedInteractions,
        interactionsBlocked: this.interactions.filter((i) => i.decision === "blocked").length,
        interactionsFailed: this.interactions.filter((i) => i.decision === "failed").length,
        maxDepthReached: this.maxDepthReached,
        navigationCoverage: discoveredTargets === 0 ? 0 : Math.round((completed.length / discoveredTargets) * 1000) / 1000
      }
    };
  }
}

function compareEntries(a: QueueEntry, b: QueueEntry): number {
  return (
    a.target.depth - b.target.depth ||
    Number(b.target.inNavigationMenu) - Number(a.target.inNavigationMenu) ||
    Number(b.visible) - Number(a.visible) ||
    a.order - b.order
  );
}

function pageIdFor(key: string): string {
  return `page_${shortHash(key)}`;
}

function toCandidate(
  observation: ObservationBase,
  elementType: InteractionCandidate["elementType"],
  formObservationId: string | null,
  expanded: boolean | null,
  selected: boolean | null
): InteractionCandidate {
  return {
    elementType,
    tagName: observation.tagName,
    role: observation.role,
    accessibleName: observation.accessibleName,
    visible: observation.visible,
    disabled: observation.disabled,
    formObservationId,
    expanded,
    selected,
    locatorCandidates: observation.locatorCandidates
  };
}

function toLocator(page: Page, candidate: LocatorCandidate): Locator {
  switch (candidate.strategy) {
    case "role":
      // Role names come from validated ARIA role tokens.
      return page.getByRole(candidate.role as Parameters<Page["getByRole"]>[0], { name: candidate.value, exact: true });
    case "label":
      return page.getByLabel(candidate.value, { exact: true });
    default:
      return page.locator(candidate.selector ?? candidate.value);
  }
}

/** Reads ARIA/disclosure state through Playwright's utility world (not page scripts). */
async function readAriaState(
  locator: Locator,
  tagName: string
): Promise<{ expanded: boolean | null; selected: boolean | null; href: string | null }> {
  if (tagName === "summary") {
    const open = await locator.locator("xpath=..").getAttribute("open", { timeout: 1_000 });
    return { expanded: open !== null, selected: null, href: null };
  }
  const [expanded, selected, href] = await Promise.all([
    locator.getAttribute("aria-expanded", { timeout: 1_000 }),
    locator.getAttribute("aria-selected", { timeout: 1_000 }),
    locator.getAttribute("href", { timeout: 1_000 })
  ]);
  return {
    expanded: expanded === "true" ? true : expanded === "false" ? false : null,
    selected: selected === "true" ? true : selected === "false" ? false : null,
    href
  };
}

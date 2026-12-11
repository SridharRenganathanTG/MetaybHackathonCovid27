import type { LocatorCandidate } from "../discovery.types.js";
import { DiscoveryError } from "../discovery.errors.js";
import type { ExplorationResult, InteractionRecord, StateSnapshot } from "../exploration/exploration.types.js";
import { mentionsRiskyAction } from "../exploration/safety-policy.js";
import { shortHash } from "../exploration/state-fingerprint.js";
import type { AnalysisResult } from "../intelligence/analysis.service.js";
import { safePath, TextCleaner } from "../intelligence/context-compiler.js";
import { lexicalSupport } from "../intelligence/evidence-validator.js";
import type { BusinessCapability } from "../intelligence/semantic.schemas.js";
import { validateProductGraph } from "./graph-integrity.js";
import {
  DEMO_READINESS,
  POLICY_BLOCK_REASONS,
  disqualifyingBlock,
  VERIFICATION_SCOPES,
  type CapabilityProfile,
  type CapabilityTargetElement,
  type DemoReadiness,
  type EdgeBasis,
  type GraphEvidence,
  type GraphMetrics,
  type GraphWarning,
  type NavigationCandidate,
  type NavigationStep,
  type PcgEdge,
  type PcgEdgeType,
  type PcgNode,
  type PcgNodeType,
  type PcgPropertyValue,
  type ProductGraph,
  type StepElement,
  type VerificationScope
} from "./product-graph.types.js";

/**
 * Deterministic Product Capability Graph builder (Phase 4). No AI calls, no
 * browser actions: it only joins what the server already holds for one
 * session (exploration result + internal state snapshots) with one analysis
 * of that same session, then classifies every capability.
 *
 * Rules:
 * - every reference is resolved against the session; unresolvable ones are
 *   dropped and counted, never invented;
 * - relationships are "observed" (server evidence), "inferred" (validated AI
 *   claim) or "structural" (organisation added by the builder);
 * - no dependency, prerequisite or execution relationships between business
 *   items are created; navigation exists only between application states,
 *   and only executed, policy-eligible steps form executable paths;
 * - only minimal redacted evidence is retained (labels, paths, locators of
 *   referenced elements; never values, cookies or raw page content).
 */

export interface GraphBuildInput {
  graphId: string;
  displayName?: string | undefined;
  session: { sessionId: string; result: ExplorationResult; snapshots: StateSnapshot[] };
  analysis: AnalysisResult;
  createdAt: Date;
  ttlMs: number;
  maxPathSteps: number;
}

/** Actions a read-only demonstration may show (search needs typed input, so it is excluded). */
const DEMO_ACTIONS = new Set(["view", "navigate"]);
/** Actions that do not change application data. */
const NON_MUTATING_ACTIONS = new Set(["view", "navigate", "search"]);
const MAX_CANDIDATES = 3;
const PROCESS_NOTES = [
  "The model asserted verification",
  "The safety policy did not exercise",
  "The capability is behind an authentication wall"
];

type ElementInfo = { label: string; elementType: string | null; stateId: string | null; locators: LocatorCandidate[] };

const RECORD_LINK_LABEL = "[record link]";
/** Locator strategies that do not embed visible text. */
const STRUCTURAL_LOCATORS = new Set(["testId", "css", "cssPath"]);

export function graphScope(graphId: string): string {
  return `g${graphId.replace(/[^0-9a-f]/gi, "").slice(0, 12).toLowerCase()}`;
}

export function buildProductGraph(input: GraphBuildInput): ProductGraph {
  const { result, snapshots } = input.session;
  const analysis = input.analysis;
  if (analysis.sessionId !== input.session.sessionId || result.session.sessionId !== input.session.sessionId) {
    throw new DiscoveryError("ANALYSIS_NOT_FOUND", { message: "The analysis does not belong to this discovery session." });
  }
  return new Builder(input).build();
}

class Builder {
  private readonly scope: string;
  private readonly nodes = new Map<string, PcgNode>();
  private readonly edges = new Map<string, PcgEdge>();
  private readonly cleaner = new TextCleaner();
  private readonly warnings: GraphWarning[] = [];
  private readonly result: ExplorationResult;
  private readonly analysis: AnalysisResult;
  private duplicatesMerged = 0;
  private invalidReferences = 0;
  private notImported = 0;
  /** "View <screen>" capabilities the builder added; they are not analysis orphans. */
  private readonly screenCapabilities = new Set<string>();

  /* Session indexes (server-owned data only). */
  private readonly knownEvidence = new Set<string>();
  private readonly captureState = new Map<string, string>();
  private readonly elements = new Map<string, ElementInfo>();
  private readonly interactions = new Map<string, InteractionRecord>();
  private readonly interactionsByElement = new Map<string, InteractionRecord[]>();
  private readonly statesById: Map<string, ExplorationResult["states"][number]>;
  private readonly pageStates = new Map<string, string>();
  /** Links into record pages (opaque id in the path): their text is typically a customer or person name. */
  private readonly recordLinks = new Set<string>();

  constructor(private readonly input: GraphBuildInput) {
    this.scope = graphScope(input.graphId);
    this.result = input.session.result;
    this.analysis = input.analysis;
    this.statesById = new Map(this.result.states.map((s) => [s.stateId, s]));
    this.indexSession();
  }

  /* ----------------------------------------------------------------------- */

  build(): ProductGraph {
    const startStateId = this.startStateId();
    const productNodeId = this.addProduct();
    this.addApplicationStructure(startStateId);
    const adjacency = this.navigationAdjacency();
    const reach = this.shortestPaths(startStateId, adjacency);

    const moduleNodes = new Map<string, string>();
    for (const module of this.analysis.modules) {
      const id = this.addNode("MODULE", `mod:${module.moduleId}`, module.name, module.moduleId, {
        description: module.description,
        business: true
      }, module.evidenceIds);
      moduleNodes.set(module.moduleId, id);
      this.addEdge("CONTAINS", productNodeId, id, "structural", [], { relation: "product_has_module" });
    }

    const entityNodes = new Map<string, string>();
    for (const entity of this.analysis.entities) {
      const id = this.addNode("BUSINESS_ENTITY", `ent:${entity.entityId}`, entity.name, entity.entityId, {
        attributes: entity.attributes.map((a) => this.clean(a, 60)).filter(Boolean)
      }, entity.evidenceIds);
      entityNodes.set(entity.entityId, id);
    }

    let unclassifiedId: string | null = null;
    const profiles: CapabilityProfile[] = [];
    for (const capability of this.analysis.capabilities) {
      let moduleNodeId = capability.moduleId ? moduleNodes.get(capability.moduleId) : undefined;
      const unclassified = moduleNodeId === undefined;
      if (moduleNodeId === undefined) {
        unclassifiedId ??= this.addUnclassified(productNodeId);
        moduleNodeId = unclassifiedId;
      }
      profiles.push(this.addCapability(capability, moduleNodeId, unclassified, entityNodes, reach, startStateId));
    }
    profiles.push(...this.addScreenCapabilities(profiles, productNodeId, entityNodes, reach, startStateId));

    this.importAnalysisRelationships(profiles, entityNodes);
    return this.finish(productNodeId, startStateId, profiles);
  }

  /* ----------------------------------------------------------------------- */
  /* Session indexing                                                          */
  /* ----------------------------------------------------------------------- */

  private indexSession(): void {
    const { result } = this;
    for (const capture of result.evidence.pageCaptures) this.knownEvidence.add(capture.observationId);
    for (const observation of result.evidence.observations) {
      this.knownEvidence.add(observation.observationId);
      this.elements.set(observation.observationId, {
        label: observation.accessibleName,
        elementType: observation.elementType,
        stateId: null,
        locators: []
      });
    }
    for (const state of result.states) this.captureState.set(state.pageCaptureObservationId, state.stateId);
    for (const page of result.pages) this.pageStates.set(page.pageId, page.stateId);
    for (const interaction of result.interactions) {
      this.knownEvidence.add(interaction.interactionId);
      this.interactions.set(interaction.interactionId, interaction);
      const list = this.interactionsByElement.get(interaction.elementObservationId) ?? [];
      list.push(interaction);
      this.interactionsByElement.set(interaction.elementObservationId, list);
    }
    const place = (id: string, stateId: string, label?: string, elementType?: string) => {
      const info = this.elements.get(id);
      if (!info) return;
      info.stateId ??= stateId;
      if (!info.label && label) info.label = label;
      if (!info.elementType && elementType) info.elementType = elementType;
    };
    for (const snapshot of this.input.session.snapshots) {
      for (const [id, locators] of Object.entries(snapshot.locators ?? {})) {
        place(id, snapshot.stateId);
        const info = this.elements.get(id);
        if (info && info.locators.length === 0) info.locators = locators;
      }
      for (const h of snapshot.headings) place(h.id, snapshot.stateId);
      for (const n of snapshot.navigation) {
        place(n.id, snapshot.stateId);
        for (const item of n.items) place(item.id, snapshot.stateId);
      }
      for (const group of [snapshot.buttons, snapshot.links, snapshot.fields, snapshot.forms, snapshot.tables, snapshot.tabs, snapshot.dialogs]) {
        for (const item of group) place(item.id, snapshot.stateId);
      }
    }
    // Phase 2 graph: element -> state placement for anything not in a snapshot.
    for (const edge of result.graph.edges) {
      if (edge.type === "OBSERVED_ON") place(edge.source, edge.target);
    }
  }

  /**
   * Where the product actually starts: the URL the start page loaded at (after redirects such as apex to
   * www), so the origin matches the recorded states. Falls back to the requested URL.
   */
  private entryUrl(): string {
    const start = [...this.result.pages].sort((a, b) => a.depth - b.depth)[0];
    return start?.url ?? this.result.session.startUrl;
  }

  private startStateId(): string | null {
    const start = [...this.result.pages].sort((a, b) => a.depth - b.depth)[0];
    return start?.stateId ?? this.result.states[0]?.stateId ?? null;
  }

  /* ----------------------------------------------------------------------- */
  /* Nodes and edges                                                           */
  /* ----------------------------------------------------------------------- */

  private nodeId(local: string): string {
    return `${this.scope}:${local}`;
  }

  /** Deterministic edge id (also used by navigation steps to reference the edge they traverse). */
  private edgeId(type: PcgEdgeType, source: string, target: string): string {
    return this.nodeId(`e:${shortHash(`${type}|${source}|${target}`)}`);
  }

  private stateNode(stateId: string): string {
    return this.nodeId(`state:${stateId}`);
  }

  private clean(value: string | null | undefined, max = 120): string {
    return this.cleaner.clean(value, max);
  }

  private knownOnly(ids: readonly string[]): string[] {
    const kept = [...new Set(ids)].filter((id) => this.knownEvidence.has(id));
    this.invalidReferences += new Set(ids).size - kept.length;
    return kept;
  }

  private addNode(
    type: PcgNodeType,
    local: string,
    label: string,
    sourceId: string | null,
    properties: Record<string, PcgPropertyValue>,
    evidence: readonly string[],
    structural = false
  ): string {
    const id = this.nodeId(local);
    const existing = this.nodes.get(id);
    const evidenceIds = this.knownOnly(evidence);
    if (existing) {
      for (const e of evidenceIds) if (!existing.evidenceIds.includes(e)) existing.evidenceIds.push(e);
      return id;
    }
    this.nodes.set(id, {
      id,
      type,
      label: this.clean(label, 120) || (structural ? label : "[unlabelled]"),
      sourceId,
      structural,
      properties,
      evidenceIds
    });
    return id;
  }

  private addEdge(
    type: PcgEdgeType,
    source: string,
    target: string,
    basis: EdgeBasis,
    evidence: readonly string[],
    properties: Record<string, PcgPropertyValue> = {}
  ): string | null {
    if (!this.nodes.has(source) || !this.nodes.has(target)) return null;
    const evidenceIds = this.knownOnly(evidence);
    // Non-structural relationships need evidence; without it they are not created.
    if (basis !== "structural" && evidenceIds.length === 0) return null;
    const id = this.edgeId(type, source, target);
    const existing = this.edges.get(id);
    if (existing) {
      this.duplicatesMerged += 1;
      for (const e of evidenceIds) if (!existing.evidenceIds.includes(e)) existing.evidenceIds.push(e);
      if (rank(basis) > rank(existing.basis)) existing.basis = basis;
      Object.assign(existing.properties, properties);
      return id;
    }
    this.edges.set(id, { id, type, source, target, basis, properties, evidenceIds });
    return id;
  }

  private addProduct(): string {
    const product = this.analysis.product;
    const origin = safeOrigin(this.entryUrl());
    const name = product?.name ?? null;
    const label = this.input.displayName ?? name ?? origin;
    return this.addNode(
      "PRODUCT",
      "product",
      label,
      null,
      {
        name,
        category: product?.category ?? null,
        businessPurpose: product?.businessPurpose ?? null,
        origin,
        inferred: product !== null
      },
      product?.evidenceIds ?? [],
      product === null
    );
  }

  private addUnclassified(productNodeId: string): string {
    const id = this.addNode(
      "MODULE",
      "mod:unclassified",
      "Unclassified",
      null,
      {
        business: false,
        description: "Structural group created by the graph builder for capabilities the analysis did not assign to a module. It is not a business module."
      },
      [],
      true
    );
    this.addEdge("CONTAINS", productNodeId, id, "structural", [], { relation: "product_has_structural_group" });
    return id;
  }

  private addApplicationStructure(startStateId: string | null): void {
    const { result } = this;
    const visitedPages = new Set(result.pages.map((p) => p.pageId));
    for (const page of result.pages) {
      const label = isRecordUrl(page.url) ? safePath(page.url) : page.title || safePath(page.url) || "/";
      this.addNode("APPLICATION_PAGE", `page:${page.pageId}`, label, page.pageId, {
        path: safePath(page.url),
        depth: page.depth,
        httpStatus: page.httpStatus,
        visited: true
      }, [page.pageCaptureObservationId]);
    }
    // Pages that were linked but never loaded stay visible, marked as not visited.
    for (const node of result.graph.nodes) {
      if (node.type !== "application_page" || visitedPages.has(node.id)) continue;
      const url = typeof node.properties.url === "string" ? node.properties.url : null;
      this.addNode("APPLICATION_PAGE", `page:${node.id}`, isRecordUrl(url) ? safePath(url) : node.label, node.id, {
        path: safePath(url),
        depth: null,
        httpStatus: null,
        visited: false
      }, node.evidence);
    }

    for (const state of result.states) {
      const record = isRecordUrl(state.url);
      const stateNode = this.addNode("APPLICATION_STATE", `state:${state.stateId}`, record ? safePath(state.url) : state.title || safePath(state.url) || "/", state.stateId, {
        path: safePath(state.url),
        trigger: state.trigger,
        authenticationWall: state.authenticationWall,
        isStart: state.stateId === startStateId,
        recordPage: record,
        headings: record ? [] : state.headings.slice(0, 5).map((h) => this.clean(h, 80)).filter(Boolean)
      }, [state.pageCaptureObservationId]);
      const pageNode = this.nodeId(`page:${state.pageId}`);
      this.addEdge("CONTAINS", pageNode, stateNode, "observed", [state.pageCaptureObservationId], { relation: "page_renders_state" });
      const capture = this.addNode("OBSERVATION", `obs:${state.pageCaptureObservationId}`, `Page capture of ${safePath(state.url) || "/"}`, state.pageCaptureObservationId, {
        kind: "page_capture",
        observedAt: state.observedAt
      }, [state.pageCaptureObservationId]);
      this.addEdge("OBSERVED_ON", capture, stateNode, "observed", [state.pageCaptureObservationId]);
    }

    for (const interaction of result.interactions) {
      const node = this.addNode("INTERACTION", `int:${interaction.interactionId}`, `${interaction.action ?? "interaction"}: ${interaction.elementLabel}`, interaction.interactionId, {
        decision: interaction.decision,
        action: interaction.action,
        policyReason: interaction.reason,
        stateChanged: interaction.stateChanged,
        effectObserved: interaction.effectObserved
      }, [interaction.interactionId]);
      this.addEdge("OBSERVED_ON", node, this.stateNode(interaction.stateId), "observed", [interaction.interactionId]);
      if (interaction.decision === "executed" && interaction.stateChanged && interaction.resultStateId && interaction.action) {
        const element = this.addElement(interaction.elementObservationId);
        this.addEdge(
          interaction.action === "expand" ? "EXPANDS_TO" : "SWITCHES_TO",
          this.stateNode(interaction.stateId),
          this.stateNode(interaction.resultStateId),
          "observed",
          [interaction.interactionId, interaction.elementObservationId],
          { executed: true, interactionNodeId: node, elementNodeId: element }
        );
      }
    }

    // Phase 2 navigation edges: state -> page, marked executed when the page was loaded.
    const pageUrls = new Map<string, string | null>(result.pages.map((p) => [p.pageId, p.url]));
    for (const node of result.graph.nodes) {
      if (node.type === "application_page" && !pageUrls.has(node.id)) pageUrls.set(node.id, typeof node.properties.url === "string" ? node.properties.url : null);
    }
    for (const edge of result.graph.edges) {
      if (edge.type !== "NAVIGATES_TO") continue;
      const toRecord = isRecordUrl(pageUrls.get(edge.target));
      if (toRecord) for (const id of edge.evidence) if (this.elements.get(id)?.elementType === "link") this.recordLinks.add(id);
      this.addEdge("NAVIGATES_TO", this.stateNode(edge.source), this.nodeId(`page:${edge.target}`), "observed", edge.evidence, {
        executed: visitedPages.has(edge.target),
        inNavigationMenu: edge.properties.inNavigationMenu === true,
        labels: toRecord ? [] : Array.isArray(edge.properties.labels) ? edge.properties.labels.map((l) => this.clean(l, 60)).filter(Boolean) : []
      });
    }
  }

  /** Label and locators safe to retain: record links lose their text and text-based locators. */
  private elementView(observationId: string): { label: string; locators: LocatorCandidate[] } {
    const info = this.elements.get(observationId);
    if (!info) return { label: "", locators: [] };
    if (this.recordLinks.has(observationId)) {
      return { label: RECORD_LINK_LABEL, locators: info.locators.filter((l) => STRUCTURAL_LOCATORS.has(l.strategy)) };
    }
    return { label: this.clean(info.label, 80), locators: info.locators };
  }

  private addElement(observationId: string): string | null {
    const info = this.elements.get(observationId);
    if (!info) return null;
    const view = this.elementView(observationId);
    const id = this.addNode("UI_ELEMENT", `el:${observationId}`, view.label || info.elementType || "element", observationId, {
      elementType: info.elementType,
      locatorCount: view.locators.length
    }, [observationId]);
    if (info.stateId) this.addEdge("OBSERVED_ON", id, this.stateNode(info.stateId), "observed", [observationId]);
    return id;
  }

  /* ----------------------------------------------------------------------- */
  /* Navigation resolution                                                     */
  /* ----------------------------------------------------------------------- */

  /** Executed, policy-eligible steps only: loaded pages and executed state-changing interactions. */
  private navigationAdjacency(): Map<string, Array<Omit<NavigationStep, "order">>> {
    const adjacency = new Map<string, Array<Omit<NavigationStep, "order">>>();
    const push = (from: string, step: Omit<NavigationStep, "order">) => {
      const list = adjacency.get(from) ?? [];
      if (!list.some((s) => s.toStateNodeId === step.toStateNodeId)) list.push(step);
      adjacency.set(from, list);
    };
    const visited = new Map(this.result.pages.map((p) => [p.pageId, p]));
    const targets = [...this.result.targets.completed];
    for (const edge of this.result.graph.edges) {
      if (edge.type !== "NAVIGATES_TO") continue;
      const page = visited.get(edge.target);
      if (!page) continue; // observed but never loaded: not an executable step
      const destination = targets.find((t) => t.pageId === page.pageId)?.duplicateOfStateId ?? page.stateId;
      if (!destination || destination === edge.source || !this.statesById.has(destination)) continue;
      const link = edge.evidence.find((id) => this.elements.get(id)?.elementType === "link");
      if (link && safePath(page.url).includes(":id")) this.recordLinks.add(link);
      push(edge.source, {
        action: "navigate",
        edgeId: this.edgeId("NAVIGATES_TO", this.stateNode(edge.source), this.nodeId(`page:${edge.target}`)),
        fromStateNodeId: this.stateNode(edge.source),
        toStateNodeId: this.stateNode(destination),
        url: stripQuery(page.url),
        element: this.lazyElement(link),
        executedAs: "url_navigation",
        evidenceIds: this.knownOnly([...(link ? [link] : []), page.pageCaptureObservationId])
      });
    }
    for (const interaction of this.result.interactions) {
      if (interaction.decision !== "executed" || !interaction.stateChanged || !interaction.resultStateId || !interaction.action) continue;
      push(interaction.stateId, {
        action: interaction.action,
        edgeId: this.edgeId(interaction.action === "expand" ? "EXPANDS_TO" : "SWITCHES_TO", this.stateNode(interaction.stateId), this.stateNode(interaction.resultStateId)),
        interactionId: interaction.interactionId,
        fromStateNodeId: this.stateNode(interaction.stateId),
        toStateNodeId: this.stateNode(interaction.resultStateId),
        url: null,
        element: this.lazyElement(interaction.elementObservationId),
        executedAs: "element_click",
        evidenceIds: this.knownOnly([interaction.interactionId, interaction.elementObservationId])
      });
    }
    return adjacency;
  }

  /** Element nodes for path steps are only materialised when a capability path uses them. */
  private lazyElement(observationId: string | undefined): StepElement | null {
    if (!observationId || !this.elements.has(observationId)) return null;
    const info = this.elements.get(observationId)!;
    return { nodeId: this.nodeId(`el:${observationId}`), elementType: info.elementType, ...this.elementView(observationId) };
  }

  /** Breadth-first shortest executed paths from the start state, bounded by maxPathSteps. */
  private shortestPaths(
    startStateId: string | null,
    adjacency: Map<string, Array<Omit<NavigationStep, "order">>>
  ): Map<string, NavigationStep[]> {
    const paths = new Map<string, NavigationStep[]>();
    if (!startStateId) return paths;
    const start = this.result.pages.find((p) => p.stateId === startStateId);
    const open: NavigationStep = {
      order: 1,
      action: "open_start_url",
      edgeId: null,
      fromStateNodeId: null,
      toStateNodeId: this.stateNode(startStateId),
      url: stripQuery(start?.url ?? this.result.session.startUrl),
      element: null,
      executedAs: "url_navigation",
      evidenceIds: this.knownOnly([this.statesById.get(startStateId)?.pageCaptureObservationId ?? ""].filter(Boolean))
    };
    paths.set(startStateId, [open]);
    const queue = [startStateId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      const path = paths.get(current)!;
      if (path.length >= this.input.maxPathSteps) continue;
      for (const step of adjacency.get(current) ?? []) {
        const stateId = step.toStateNodeId.slice(`${this.scope}:state:`.length);
        if (paths.has(stateId)) continue;
        paths.set(stateId, [...path, { ...step, order: path.length + 1 }]);
        queue.push(stateId);
      }
    }
    return paths;
  }

  /* ----------------------------------------------------------------------- */
  /* Capabilities                                                              */
  /* ----------------------------------------------------------------------- */

  private addCapability(
    capability: BusinessCapability,
    moduleNodeId: string,
    unclassified: boolean,
    entityNodes: Map<string, string>,
    reach: Map<string, NavigationStep[]>,
    startStateId: string | null
  ): CapabilityProfile {
    const stateIds = capability.stateIds.filter((id) => this.statesById.has(id));
    const elementIds = capability.elementIds.filter((id) => this.elements.has(id));
    this.invalidReferences += capability.stateIds.length - stateIds.length + (capability.elementIds.length - elementIds.length);
    const evidenceIds = this.knownOnly(capability.evidenceIds);

    const nodeId = this.addNode("CAPABILITY", `cap:${capability.capabilityId}`, capability.name, capability.capabilityId, {
      action: capability.action,
      risk: capability.risk,
      status: capability.status,
      lexicalSupport: capability.lexicalSupport
    }, evidenceIds);
    this.addEdge("PROVIDES", moduleNodeId, nodeId, unclassified ? "structural" : "inferred", unclassified ? [] : evidenceIds.length > 0 ? evidenceIds : [], {
      assignedBy: unclassified ? "graph_builder" : "analysis"
    });
    // An inferred PROVIDES edge needs evidence; without it, fall back to a structural link so the capability is never orphaned.
    if (!unclassified && ![...this.edges.values()].some((e) => e.type === "PROVIDES" && e.target === nodeId)) {
      this.addEdge("PROVIDES", moduleNodeId, nodeId, "structural", [], { assignedBy: "analysis", unevidenced: true });
    }

    const elementStates = new Map<string, string[]>();
    const elementNodeIds: string[] = [];
    for (const id of elementIds) {
      const element = this.addElement(id);
      if (!element) continue;
      elementNodeIds.push(element);
      const info = this.elements.get(id)!;
      const support = lexicalSupport(capability.name, [info.label]);
      this.addEdge("EXPOSED_BY", nodeId, element, support > 0 ? "observed" : "inferred", [id], { labelSupport: support });
      if (info.stateId) elementStates.set(info.stateId, [...(elementStates.get(info.stateId) ?? []), id]);
    }
    const allStates = [...new Set([...stateIds, ...elementStates.keys()])];
    for (const stateId of allStates) {
      const state = this.statesById.get(stateId)!;
      const cited = elementStates.get(stateId) ?? [];
      this.addEdge("AVAILABLE_ON", nodeId, this.stateNode(stateId), cited.length > 0 ? "observed" : "inferred", [state.pageCaptureObservationId, ...cited]);
    }
    for (const id of evidenceIds) {
      const stateId = this.captureState.get(id);
      if (stateId) this.addEdge("SUPPORTED_BY", nodeId, this.nodeId(`obs:${id}`), "observed", [id]);
    }
    const targetInteractions = elementIds.flatMap((id) => this.interactionsByElement.get(id) ?? []);
    for (const interaction of targetInteractions) {
      this.addEdge("SUPPORTED_BY", nodeId, this.nodeId(`int:${interaction.interactionId}`), "observed", [interaction.interactionId]);
    }

    const entityNodeIds = this.analysis.entities
      .filter((e) => e.capabilityIds.includes(capability.capabilityId))
      .map((e) => entityNodes.get(e.entityId))
      .filter((id): id is string => id !== undefined);

    // Navigation candidates: shortest executed paths to the capability's states.
    const candidates: NavigationCandidate[] = [];
    for (const stateId of allStates) {
      const steps = reach.get(stateId);
      if (steps) candidates.push({ targetStateNodeId: this.stateNode(stateId), steps: steps.map((s) => this.materialise(s)) });
    }
    // Prefer the states the capability itself cites (over states that merely
    // hold a cited element), then states whose path, title or headings name
    // what the capability is about (a capability cited on several screens is
    // demonstrated on its own screen, not on whichever is closest to the
    // start), then shorter paths.
    const cited = new Set(stateIds.map((id) => this.stateNode(id)));
    const relevance = new Map(allStates.map((id) => [this.stateNode(id), stateRelevance(capability.name, this.statesById.get(id)!)]));
    candidates.sort(
      (a, b) =>
        Number(!cited.has(a.targetStateNodeId)) - Number(!cited.has(b.targetStateNodeId)) ||
        (relevance.get(b.targetStateNodeId) ?? 0) - (relevance.get(a.targetStateNodeId) ?? 0) ||
        a.steps.length - b.steps.length
    );
    const navigation = {
      resolved: candidates.length > 0,
      reason:
        candidates.length > 0
          ? null
          : allStates.length === 0
            ? "The capability cites no application state of this session."
            : startStateId === null
              ? "The exploration has no start state."
              : "No executed, policy-eligible path from the start state reaches the capability's states.",
      candidates: candidates.slice(0, MAX_CANDIDATES)
    };

    const targetElements: CapabilityTargetElement[] = elementIds.map((id) => {
      const info = this.elements.get(id)!;
      const records = this.interactionsByElement.get(id) ?? [];
      const executed = records.find((r) => r.decision === "executed");
      const blocked = records.find((r) => r.decision === "blocked");
      const failed = records.find((r) => r.decision === "failed");
      const chosen = executed ?? blocked ?? failed;
      return {
        nodeId: this.nodeId(`el:${id}`),
        elementType: info.elementType,
        ...this.elementView(id),
        interaction: chosen ? chosen.decision : "not_attempted",
        policyReason: blocked?.reason ?? null
      };
    });

    const { scope, scopeEvidence } = this.verificationScope(elementIds, candidates, allStates);
    const pageNodeIds = [...new Set(allStates.map((id) => this.nodeId(`page:${this.statesById.get(id)!.pageId}`)))];
    const profile: CapabilityProfile = {
      nodeId,
      capabilityId: capability.capabilityId,
      name: this.clean(capability.name, 120) || "[unlabelled]",
      description: this.clean(capability.description, 300),
      businessPurpose: this.clean(capability.businessPurpose, 300),
      action: capability.action,
      risk: capability.risk,
      moduleNodeId,
      moduleName: this.nodes.get(moduleNodeId)!.label,
      unclassified,
      status: capability.status,
      lexicalSupport: capability.lexicalSupport,
      verificationScope: scope,
      verificationEvidenceIds: scopeEvidence,
      readiness: "INSUFFICIENT_EVIDENCE",
      readinessReasons: [],
      demoCandidate: false,
      pageNodeIds,
      stateNodeIds: allStates.map((id) => this.stateNode(id)),
      elementNodeIds,
      entityNodeIds,
      evidenceIds,
      navigation,
      targetElements,
      restrictions: [],
      uncertainties: capability.uncertainties.map((u) => this.clean(u, 200)).filter(Boolean)
    };
    this.classifyReadiness(profile, allStates, startStateId);
    const node = this.nodes.get(nodeId)!;
    Object.assign(node.properties, {
      verificationScope: profile.verificationScope,
      readiness: profile.readiness,
      demoCandidate: profile.demoCandidate,
      unclassified
    });
    return profile;
  }

  /**
   * Language-model analysis varies between runs and sometimes names no
   * read-only capability for a screen discovery did load (for example a list
   * page). Each such screen gets a "View <screen>" capability built only from
   * server-owned facts: a loaded, non-record, non-authenticated page state,
   * reached over executed steps, with its page capture as evidence. It claims
   * nothing beyond "this screen can be shown"; readiness is still classified
   * by the same deterministic rules as every other capability.
   */
  private addScreenCapabilities(
    profiles: CapabilityProfile[],
    productNodeId: string,
    entityNodes: Map<string, string>,
    reach: Map<string, NavigationStep[]>,
    startStateId: string | null
  ): CapabilityProfile[] {
    const covered = new Set(
      profiles
        .filter((p) => p.readiness === "READY_FOR_READ_ONLY_DEMO")
        .map((p) => p.navigation.candidates[0]?.targetStateNodeId)
        .filter((id): id is string => id !== undefined)
    );
    const added: CapabilityProfile[] = [];
    const seen = new Set<string>();
    let groupId: string | null = null;
    // Title segments on several pages are the site's name ("About | Acme"), not a screen's.
    const segmentCounts = new Map<string, number>();
    for (const s of new Set(this.result.pages.map((p) => this.statesById.get(p.stateId)).filter((s) => s !== undefined))) {
      for (const seg of new Set(titleSegments(s.title))) segmentCounts.set(seg.toLowerCase(), (segmentCounts.get(seg.toLowerCase()) ?? 0) + 1);
    }
    const sharedTitleSegments = new Set([...segmentCounts].filter(([, n]) => n > 1).map(([seg]) => seg));
    for (const page of this.result.pages) {
      const state = this.statesById.get(page.stateId);
      if (!state || seen.has(state.stateId)) continue;
      seen.add(state.stateId);
      const node = this.stateNode(state.stateId);
      if (state.authenticationWall || isRecordUrl(state.url) || !reach.has(state.stateId) || covered.has(node)) continue;
      // Showing a screen only follows executed, policy-eligible navigation and clicks nothing on it, so a
      // list page with a blocked button on it can still be shown. Form and payment pages are not offered.
      if (/\/(new|create|add|edit|delete|remove|checkout|payment|pay)(\/|$)/i.test(safePath(state.url))) continue;
      // Error pages (HTTP errors, and single-page apps' soft "404 / not found" screens) are not demonstrable.
      if ((page.httpStatus ?? 200) >= 400 || isErrorScreen(state.title, state.headings)) continue;
      // The executor verifies a synthesised screen by its headings: without any, it could only check the URL.
      if (state.headings.map(headingText).filter(Boolean).length === 0) continue;
      const screen = screenName(state, sharedTitleSegments);
      if (!screen || screen === "/") continue;
      const name = `View ${screen}`;
      groupId ??= this.addScreensGroup(productNodeId);
      const profile = this.addCapability(
        {
          capabilityId: `screen-${state.stateId}`,
          moduleId: null,
          name,
          description: `The ${screen} screen, loaded during discovery.`,
          businessPurpose: "",
          action: "view",
          risk: "low",
          status: "observed",
          verification: null,
          stateIds: [state.stateId],
          elementIds: [],
          evidenceIds: [state.pageCaptureObservationId],
          lexicalSupport: lexicalSupport(name, [state.title ?? "", ...state.headings.map(headingText), safePath(state.url)]),
          uncertainties: []
        },
        groupId,
        true,
        entityNodes,
        reach,
        startStateId
      );
      this.nodes.get(profile.nodeId)!.properties.synthesizedBy = "graph_builder";
      this.screenCapabilities.add(profile.nodeId);
      added.push(profile);
    }
    return added;
  }

  private addScreensGroup(productNodeId: string): string {
    const id = this.addNode(
      "MODULE",
      "mod:screens",
      "Screens",
      null,
      {
        business: false,
        description: "Structural group created by the graph builder for loaded screens the analysis named no read-only capability for. It is not a business module."
      },
      [],
      true
    );
    this.addEdge("CONTAINS", productNodeId, id, "structural", [], { relation: "product_has_structural_group" });
    return id;
  }

  /** Path steps reference element nodes; make sure those nodes exist. */
  private materialise(step: NavigationStep): NavigationStep {
    if (step.element) {
      const observationId = step.element.nodeId.slice(`${this.scope}:el:`.length);
      this.addElement(observationId);
    }
    return step;
  }

  private verificationScope(
    elementIds: string[],
    candidates: NavigationCandidate[],
    stateIds: string[]
  ): { scope: VerificationScope; scopeEvidence: string[] } {
    // BUSINESS_OUTCOME_VERIFIED is never assigned: exploration never submits
    // forms or performs state-changing actions, so no outcome evidence exists.
    const interactions = elementIds
      .flatMap((id) => this.interactionsByElement.get(id) ?? [])
      .filter((r) => r.decision === "executed" && (r.stateChanged || r.effectObserved === true));
    if (interactions.length > 0) {
      return { scope: "UI_INTERACTION_VERIFIED", scopeEvidence: interactions.map((r) => r.interactionId) };
    }
    const reachable = candidates.find((c) => {
      const stateId = c.targetStateNodeId.slice(`${this.scope}:state:`.length);
      return stateIds.includes(stateId) && !this.statesById.get(stateId)?.authenticationWall;
    });
    if (reachable) {
      return { scope: "UI_ENTRY_VERIFIED", scopeEvidence: [...new Set(reachable.steps.flatMap((s) => s.evidenceIds))].slice(0, 10) };
    }
    return { scope: "NOT_EXECUTED", scopeEvidence: [] };
  }

  /**
   * Deterministic demonstration readiness. The Phase 3 status is an input,
   * never sufficient on its own: a read-only demo also needs a reachable,
   * non-authenticated state over executed steps, resolvable evidence,
   * supported naming and no unresolved ambiguity.
   */
  private classifyReadiness(profile: CapabilityProfile, stateIds: string[], startStateId: string | null = null): void {
    const reasons: string[] = [];
    const restrictions: string[] = [];
    const set = (readiness: DemoReadiness) => {
      profile.readiness = readiness;
      profile.readinessReasons = reasons;
      profile.restrictions = restrictions;
      profile.demoCandidate = readiness === "READY_FOR_READ_ONLY_DEMO";
    };

    const mutating = !NON_MUTATING_ACTIONS.has(profile.action);
    const policyBlocked = profile.targetElements.filter((e) => e.interaction === "blocked" && POLICY_BLOCK_REASONS.has(e.policyReason ?? ""));
    for (const element of policyBlocked) restrictions.push(`The exploration safety policy blocked "${element.label}" (${element.policyReason ?? "policy"}).`);
    const blocked = policyBlocked.filter((e) => disqualifyingBlock(e, !mutating));
    const riskyLabels = mutating ? profile.targetElements.filter((e) => mentionsRiskyAction(e.label)) : [];
    const authOnly = stateIds.length > 0 && stateIds.every((id) => this.statesById.get(id)?.authenticationWall);
    if (authOnly) restrictions.push("Every application state of this capability is behind an authentication wall.");
    if (mutating) restrictions.push(`"${profile.action}" may change application data.`);
    for (const element of riskyLabels) restrictions.push(`"${element.label}" is labelled as a state-changing action (safety-policy deny-list).`);
    if (profile.risk !== "low") restrictions.push(`Risk is ${profile.risk}.`);

    if (stateIds.length === 0 || profile.evidenceIds.length === 0) {
      reasons.push("No resolvable application state or evidence in this session.");
      return set("INSUFFICIENT_EVIDENCE");
    }
    if (blocked.length > 0 || riskyLabels.length > 0) {
      reasons.push(blocked.length > 0 ? "A cited element was blocked by the exploration safety policy." : "A cited element is labelled as a state-changing action.");
      return set("BLOCKED_BY_POLICY");
    }
    if (authOnly) {
      reasons.push("Only reachable behind authentication.");
      return set("REQUIRES_AUTHENTICATION");
    }
    if (mutating || profile.risk !== "low") {
      reasons.push(mutating ? "The action may change application data: a person must approve any demonstration." : `Risk is ${profile.risk}: a person must approve any demonstration.`);
      return set("REQUIRES_HUMAN_APPROVAL");
    }
    if (profile.lexicalSupport === 0) {
      reasons.push("The capability name is not supported by its evidence.");
      return set("INSUFFICIENT_EVIDENCE");
    }
    if (!profile.navigation.resolved) {
      reasons.push(profile.navigation.reason ?? "No executed navigation path.");
      return set("REQUIRES_VALIDATION");
    }
    // A navigation whose only recorded screen is the starting one never showed its destination: opening the
    // start page would "verify" it without demonstrating anything (Phase 9).
    if (profile.action === "navigate" && startStateId !== null && stateIds.length > 0 && stateIds.every((id) => id === startStateId)) {
      reasons.push("Only the starting screen was observed: the navigation's destination was never reached.");
    }
    // A demonstration is verified on screen by recorded headings and named elements, never by the URL alone.
    if (profile.targetElements.length === 0 && stateIds.every((id) => (this.statesById.get(id)?.headings ?? []).every((h) => !headingText(h)))) {
      reasons.push("Its screens have no recorded headings or elements, so a demonstration could not be verified.");
    }
    if (!DEMO_ACTIONS.has(profile.action)) reasons.push(`"${profile.action}" needs user input that discovery never entered.`);
    if (profile.verificationScope === "NOT_EXECUTED") reasons.push("The capability's UI was not reached by executed steps.");
    if (profile.lexicalSupport < 0.5) reasons.push(`Weak lexical support (${profile.lexicalSupport}); a heuristic, not a confidence.`);
    if (profile.status !== "verified" && profile.status !== "observed") reasons.push(`Phase 3 status is "${profile.status}".`);
    const ambiguity = profile.uncertainties.filter((u) => !PROCESS_NOTES.some((note) => u.startsWith(note)));
    if (ambiguity.length > 0) reasons.push("The analysis recorded unresolved uncertainty about this capability.");
    if (reasons.length > 0) return set("REQUIRES_VALIDATION");
    reasons.push("Read-only, low risk, reachable over executed steps, evidence resolved and name supported.");
    return set("READY_FOR_READ_ONLY_DEMO");
  }

  /* ----------------------------------------------------------------------- */
  /* Analysis relationships                                                    */
  /* ----------------------------------------------------------------------- */

  private importAnalysisRelationships(profiles: CapabilityProfile[], entityNodes: Map<string, string>): void {
    const capabilityNodes = new Map(profiles.map((p) => [p.capabilityId, p.nodeId]));
    const observedPairs = new Set(
      this.analysis.relationships
        .filter((r) => r.type === "OPERATES_ON" && r.basis === "observed")
        .map((r) => `${r.sourceId}|${r.targetId}`)
    );
    for (const entity of this.analysis.entities) {
      const entityNode = entityNodes.get(entity.entityId);
      if (!entityNode) continue;
      for (const capabilityId of entity.capabilityIds) {
        const capabilityNode = capabilityNodes.get(capabilityId);
        if (!capabilityNode) {
          this.invalidReferences += 1;
          continue;
        }
        const observed = observedPairs.has(`${capabilityId}|${entity.entityId}`);
        const capability = this.analysis.capabilities.find((c) => c.capabilityId === capabilityId);
        const shared = (capability?.evidenceIds ?? []).filter((id) => entity.evidenceIds.includes(id));
        this.addEdge("OPERATES_ON", capabilityNode, entityNode, observed && shared.length > 0 ? "observed" : "inferred", shared.length > 0 ? shared : entity.evidenceIds);
      }
    }
    // Module containment is represented by PROVIDES; module-to-module navigation
    // lives on application states; sequencing claims (PRECEDES) and loose
    // associations are not imported: the graph asserts no business dependencies.
    const notImported = this.analysis.relationships.filter((r) => r.type !== "OPERATES_ON" && r.type !== "CONTAINS");
    if (notImported.length > 0) {
      this.warnings.push({
        code: "RELATIONSHIPS_NOT_IMPORTED",
        message: "Analysis relationships that would assert business dependencies or duplicate state-level navigation were not imported.",
        details: { count: notImported.length, types: [...new Set(notImported.map((r) => r.type))] }
      });
    }
    this.notImported = notImported.length;
  }

  /* ----------------------------------------------------------------------- */
  /* Finish                                                                    */
  /* ----------------------------------------------------------------------- */

  private finish(productNodeId: string, startStateId: string | null, profiles: CapabilityProfile[]): ProductGraph {
    const nodes = [...this.nodes.values()];
    const edges = [...this.edges.values()];
    const evidence = this.retainedEvidence(nodes, edges, profiles);
    const orphans = profiles.filter((p) => p.unclassified && !this.screenCapabilities.has(p.nodeId)).length;
    const metrics = this.metrics(nodes, edges, profiles, evidence.length, orphans);

    if (this.analysis.status !== "completed") {
      this.warnings.push({ code: "ANALYSIS_PARTIAL", message: "The source analysis was partial; the graph may be incomplete." });
    }
    if (this.result.session.status !== "completed") {
      this.warnings.push({ code: "EXPLORATION_INCOMPLETE", message: "The source exploration was not complete; unexplored areas are missing from the graph." });
    }
    if (orphans > 0) {
      this.warnings.push({ code: "ORPHAN_CAPABILITIES", message: "Capabilities without a module were placed in the structural Unclassified group.", details: { count: orphans } });
    }
    if (this.invalidReferences > 0) {
      this.warnings.push({ code: "INVALID_REFERENCES_DROPPED", message: "References that do not resolve in this session were dropped.", details: { count: this.invalidReferences } });
    }
    const unsupported = profiles.filter((p) => p.lexicalSupport === 0 || p.evidenceIds.length === 0).length;
    if (unsupported > 0) {
      this.warnings.push({ code: "UNSUPPORTED_CAPABILITIES", message: "Some capabilities are not supported by their evidence; they stay visible but are not demonstration candidates.", details: { count: unsupported } });
    }
    if (metrics.unresolvedNavigation > 0) {
      this.warnings.push({ code: "UNRESOLVED_NAVIGATION", message: "No executed navigation path was found for some capabilities.", details: { count: metrics.unresolvedNavigation } });
    }
    if (metrics.demoCandidates === 0) {
      this.warnings.push({ code: "NO_DEMO_CANDIDATES", message: "No capability qualifies for a read-only demonstration." });
    }
    this.warnings.push({
      code: "BUSINESS_OUTCOMES_NOT_VERIFIED",
      message: "Discovery never performs state-changing actions, so no capability has a verified business outcome."
    });

    const createdAt = this.input.createdAt;
    const product = this.analysis.product;
    const graph: ProductGraph = {
      graphId: this.input.graphId,
      scope: this.scope,
      sessionId: this.input.session.sessionId,
      analysisId: this.analysis.analysisId,
      status: this.analysis.status === "completed" && this.result.session.status === "completed" ? "complete" : "partial",
      createdAt: createdAt.toISOString(),
      expiresAt: new Date(createdAt.getTime() + this.input.ttlMs).toISOString(),
      product: {
        nodeId: productNodeId,
        name: product?.name ?? null,
        displayName: this.nodes.get(productNodeId)!.label,
        category: product?.category ? this.clean(product.category, 80) : null,
        businessPurpose: product?.businessPurpose ? this.clean(product.businessPurpose, 300) : null,
        audience: (product?.audience ?? []).map((a) => this.clean(a, 60)).filter(Boolean),
        origin: safeOrigin(this.entryUrl()),
        entryPath: safePath(this.entryUrl())
      },
      startStateNodeId: startStateId ? this.stateNode(startStateId) : null,
      nodes,
      edges,
      capabilities: profiles,
      evidence,
      metrics,
      integrity: { valid: true, errors: [], checks: {} as never },
      warnings: this.warnings
    };
    graph.integrity = validateProductGraph(graph);
    return graph;
  }

  private retainedEvidence(nodes: PcgNode[], edges: PcgEdge[], profiles: CapabilityProfile[]): GraphEvidence[] {
    const ids = new Set<string>([
      ...nodes.flatMap((n) => n.evidenceIds),
      ...edges.flatMap((e) => e.evidenceIds),
      ...profiles.flatMap((p) => [
        ...p.evidenceIds,
        ...p.verificationEvidenceIds,
        ...p.navigation.candidates.flatMap((c) => c.steps.flatMap((s) => s.evidenceIds))
      ])
    ]);
    const captures = new Map(this.result.evidence.pageCaptures.map((c) => [c.observationId, c]));
    const observations = new Map(this.result.evidence.observations.map((o) => [o.observationId, o]));
    const retained: GraphEvidence[] = [];
    for (const id of ids) {
      const capture = captures.get(id);
      if (capture) {
        const stateId = this.captureState.get(id);
        retained.push({ evidenceId: id, kind: "page_capture", label: `Page capture of ${safePath(capture.url) || "/"}`, elementType: null, stateNodeId: stateId ? this.stateNode(stateId) : null, path: safePath(capture.url), observedAt: capture.capturedAt });
        continue;
      }
      const interaction = this.interactions.get(id);
      if (interaction) {
        retained.push({ evidenceId: id, kind: "interaction", label: this.clean(`${interaction.decision} ${interaction.action ?? "interaction"}: ${interaction.elementLabel}`, 120), elementType: interaction.elementType, stateNodeId: this.stateNode(interaction.stateId), path: null, observedAt: interaction.observedAt });
        continue;
      }
      const observation = observations.get(id);
      if (observation) {
        const stateId = this.elements.get(id)?.stateId ?? null;
        const label = this.recordLinks.has(id) ? RECORD_LINK_LABEL : this.clean(observation.accessibleName, 120);
        retained.push({ evidenceId: id, kind: "element", label, elementType: observation.elementType, stateNodeId: stateId ? this.stateNode(stateId) : null, path: safePath(observation.sourceUrl), observedAt: observation.observedAt });
      }
    }
    return retained;
  }

  private metrics(nodes: PcgNode[], edges: PcgEdge[], profiles: CapabilityProfile[], evidenceRetained: number, orphans: number): GraphMetrics {
    const count = <K extends string>(values: K[], seed: Partial<Record<K, number>> = {}) => {
      const out = { ...seed } as Record<K, number>;
      for (const v of values) out[v] = (out[v] ?? 0) + 1;
      return out;
    };
    const zero = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
    return {
      nodesByType: count(nodes.map((n) => n.type)),
      edgesByType: count(edges.map((e) => e.type)),
      edgesByBasis: count(edges.map((e) => e.basis), { observed: 0, inferred: 0, structural: 0 }) as Record<EdgeBasis, number>,
      capabilities: profiles.length,
      demoCandidates: profiles.filter((p) => p.demoCandidate).length,
      byReadiness: count(profiles.map((p) => p.readiness), zero(DEMO_READINESS)),
      byVerificationScope: count(profiles.map((p) => p.verificationScope), zero(VERIFICATION_SCOPES)),
      byStatus: count(profiles.map((p) => p.status)),
      unresolvedNavigation: profiles.filter((p) => !p.navigation.resolved).length,
      orphanCapabilities: orphans,
      invalidReferencesDropped: this.invalidReferences,
      relationshipsNotImported: this.notImported,
      duplicateRelationshipsMerged: this.duplicatesMerged,
      evidenceRetained
    };
  }
}

/** Record pages (opaque id in the path) are labelled by their path pattern: titles and headings there usually name a person or customer. */
function isRecordUrl(url: string | null | undefined): boolean {
  return safePath(url).includes(":id");
}

/** Verbs and filler that say nothing about which screen a capability belongs to. */
const GENERIC_WORDS = new Set([
  "view", "see", "show", "open", "browse", "navigate", "go", "to", "the", "a", "an", "of", "and", "or", "in", "on", "for", "with",
  "manage", "list", "page", "screen", "tab", "access", "display", "get", "use", "your", "all", "new", "toggle", "overview"
]);
const topicWords = (text: string): Set<string> =>
  new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 2 && !GENERIC_WORDS.has(w) && !/^\d+$/.test(w))
      .map((w) => w.replace(/(ies)$/, "y").replace(/(es|s)$/, ""))
  );

/** How many topic words of the capability's name the state's path, title or headings contain. */
function titleSegments(title: string | null | undefined): string[] {
  return (title ?? "").split(/\s+[|–—-]\s+/).map((s) => s.trim()).filter(Boolean);
}

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/**
 * A short, recognisable screen name from server-owned facts: a concise first heading ("Orders"); else the
 * page title's own segment ("About Our Studio | Acme" -> "About Our Studio"), skipping segments shared by
 * several pages (the site name); else the last path segment ("/solutions/ai-solutions" -> "Ai Solutions").
 * Marketing headlines ("We Engineer AI Solutions for Modern Businesses.") are not used as names.
 */
function screenName(state: { url: string; title: string | null; headings: string[] }, shared: ReadonlySet<string>): string {
  const heading = headingText(state.headings[0]).replace(/\s+/g, " ").trim();
  if (heading && words(heading) <= 4 && heading.length <= 40 && !/[.!?…]$/.test(heading)) return heading;
  const own = titleSegments(state.title).find((seg) => !shared.has(seg.toLowerCase()) && words(seg) <= 6 && seg.length <= 60);
  if (own) return own;
  const path = safePath(state.url);
  if (path === "/") return "Home";
  const last = path.split("/").filter(Boolean).filter((seg) => seg !== ":id").at(-1);
  if (last) return last.split(/[-_]+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  return heading.length > 60 ? `${heading.slice(0, 59)}…` : heading;
}

/** A soft error screen ("404", "Page not found") served with HTTP 200, as single-page apps do. */
function isErrorScreen(title: string | null | undefined, headings: string[]): boolean {
  const texts = [...headings.slice(0, 2).map(headingText), ...titleSegments(title).slice(0, 1)];
  return texts.some((t) => /^(?:error\s*)?(?:404|403|500)\b|^(?:page\s+)?not\s+found\b|^something went wrong\b/i.test(t.trim()));
}

/** Heading text without the markdown level marker exploration records ("## Orders" -> "Orders"). */
function headingText(heading: string | undefined): string {
  return (heading ?? "").replace(/^#{1,6}\s+/, "");
}

function stateRelevance(capabilityName: string, state: { url: string; title: string | null; headings: string[] }): number {
  const wanted = topicWords(capabilityName);
  if (wanted.size === 0) return 0;
  const have = topicWords(`${safePath(state.url)} ${state.title ?? ""} ${state.headings.join(" ")}`);
  let score = 0;
  for (const w of wanted) if (have.has(w)) score++;
  return score;
}

function rank(basis: EdgeBasis): number {
  return basis === "observed" ? 2 : basis === "inferred" ? 1 : 0;
}

function safeOrigin(raw: string): string {
  try {
    return new URL(raw).origin;
  } catch {
    return "";
  }
}

function stripQuery(raw: string): string | null {
  try {
    const url = new URL(raw);
    url.search = "";
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return null;
  }
}

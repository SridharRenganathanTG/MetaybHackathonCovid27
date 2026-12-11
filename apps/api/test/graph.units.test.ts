import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DiscoveryError } from "../src/modules/discovery/discovery.errors.js";
import { validateProductGraph } from "../src/modules/discovery/graph/graph-integrity.js";
import { projectGraph } from "../src/modules/discovery/graph/graph-projection.js";
import { GraphIdCollisionError, InMemoryProductGraphRepository } from "../src/modules/discovery/graph/graph-repository.js";
import { buildProductGraph, graphScope } from "../src/modules/discovery/graph/product-graph-builder.js";
import { PCG_NODE_TYPES, type ProductGraph } from "../src/modules/discovery/graph/product-graph.types.js";
import { ANALYSIS_ID, graphFixture, SESSION_ID } from "./helpers/graph-fixture.js";

/** Deterministic Product Capability Graph tests: no browser, no AI. */

const GRAPH_A = "11111111-1111-4111-8111-111111111111";
const GRAPH_B = "22222222-2222-4222-8222-222222222222";

function build(graphId = GRAPH_A, mutate?: (f: ReturnType<typeof graphFixture>) => void): ProductGraph {
  const fixture = graphFixture();
  mutate?.(fixture);
  return buildProductGraph({
    graphId,
    displayName: "Orders demo",
    session: { sessionId: SESSION_ID, result: fixture.result, snapshots: fixture.snapshots },
    analysis: fixture.analysis,
    createdAt: new Date("2026-12-11T10:00:00.000Z"),
    ttlMs: 60_000,
    maxPathSteps: 8
  });
}

const byCap = (graph: ProductGraph, id: string) => {
  const capability = graph.capabilities.find((c) => c.capabilityId === id);
  assert.ok(capability, `capability ${id} missing`);
  return capability;
};

describe("Product graph construction", () => {
  const graph = build();

  it("builds a valid graph with every node type and graph-scoped ids", () => {
    assert.equal(graph.integrity.valid, true, graph.integrity.errors.join("\n"));
    for (const type of PCG_NODE_TYPES) assert.ok(graph.nodes.some((n) => n.type === type), `no ${type} node`);
    const scope = `${graphScope(GRAPH_A)}:`;
    assert.ok(graph.nodes.every((n) => n.id.startsWith(scope)));
    assert.ok(graph.edges.every((e) => e.id.startsWith(scope)));
    assert.equal(new Set(graph.nodes.map((n) => n.id)).size, graph.nodes.length);
    assert.equal(new Set(graph.edges.map((e) => e.id)).size, graph.edges.length);
    assert.equal(graph.sessionId, SESSION_ID);
    assert.equal(graph.analysisId, ANALYSIS_ID);
    assert.equal(graph.product.displayName, "Orders demo");
    assert.equal(graph.status, "complete");
  });

  it("keeps referential integrity: every endpoint and evidence id resolves", () => {
    const nodes = new Set(graph.nodes.map((n) => n.id));
    const evidence = new Set(graph.evidence.map((e) => e.evidenceId));
    for (const edge of graph.edges) {
      assert.ok(nodes.has(edge.source) && nodes.has(edge.target), edge.id);
      for (const id of edge.evidenceIds) assert.ok(evidence.has(id), `${edge.id} -> ${id}`);
      if (edge.basis !== "structural") assert.ok(edge.evidenceIds.length > 0, `${edge.id} has no evidence`);
    }
    for (const node of graph.nodes) for (const id of node.evidenceIds) assert.ok(evidence.has(id));
  });

  it("classifies demonstration readiness deterministically", () => {
    const expected: Record<string, string> = {
      cap_view_orders: "READY_FOR_READ_ONLY_DEMO",
      cap_archived: "READY_FOR_READ_ONLY_DEMO",
      cap_delete: "BLOCKED_BY_POLICY",
      cap_place: "BLOCKED_BY_POLICY",
      cap_export: "REQUIRES_HUMAN_APPROVAL",
      cap_rockets: "INSUFFICIENT_EVIDENCE",
      cap_ghost: "INSUFFICIENT_EVIDENCE",
      cap_reports: "REQUIRES_VALIDATION",
      cap_account: "REQUIRES_AUTHENTICATION",
      cap_ambiguous: "REQUIRES_VALIDATION"
    };
    for (const [id, readiness] of Object.entries(expected)) {
      const capability = byCap(graph, id);
      assert.equal(capability.readiness, readiness, `${id}: ${capability.readinessReasons.join(" ")}`);
      assert.equal(capability.demoCandidate, readiness === "READY_FOR_READ_ONLY_DEMO");
    }
    // Two from the analysis, plus the builder's "View Orders portal" screen capability.
    assert.equal(graph.metrics.demoCandidates, 3);
    assert.ok(byCap(graph, "cap_delete").restrictions.some((r) => r.includes("risky_label")));
  });

  it("preserves the Phase 3 status and never lets it decide readiness on its own", () => {
    // cap_ambiguous is "verified" in Phase 3 but carries unresolved uncertainty.
    const ambiguous = byCap(graph, "cap_ambiguous");
    assert.equal(ambiguous.status, "verified");
    assert.equal(ambiguous.demoCandidate, false);
    // cap_reports is "verified" but has no executed path from the start state.
    assert.equal(byCap(graph, "cap_reports").status, "verified");
    assert.equal(byCap(graph, "cap_reports").demoCandidate, false);
  });

  it("assigns verification scopes only from execution evidence", () => {
    assert.equal(byCap(graph, "cap_archived").verificationScope, "UI_INTERACTION_VERIFIED");
    assert.deepEqual(byCap(graph, "cap_archived").verificationEvidenceIds, ["int_tab"]);
    assert.equal(byCap(graph, "cap_view_orders").verificationScope, "UI_ENTRY_VERIFIED");
    assert.equal(byCap(graph, "cap_reports").verificationScope, "NOT_EXECUTED");
    assert.equal(byCap(graph, "cap_account").verificationScope, "NOT_EXECUTED", "auth-walled state is not a verified entry");
    assert.ok(graph.capabilities.every((c) => c.verificationScope !== "BUSINESS_OUTCOME_VERIFIED"));
    assert.ok(graph.warnings.some((w) => w.code === "BUSINESS_OUTCOMES_NOT_VERIFIED"));
  });

  it("resolves ordered navigation paths over executed steps, with ranked locators", () => {
    const archived = byCap(graph, "cap_archived");
    assert.equal(archived.navigation.resolved, true);
    const path = archived.navigation.candidates[0]!.steps;
    assert.deepEqual(path.map((s) => s.action), ["open_start_url", "navigate", "switch_tab"]);
    assert.deepEqual(path.map((s) => s.order), [1, 2, 3]);
    assert.equal(path[0]!.url, "https://shop.example/");
    assert.equal(path[1]!.url, "https://shop.example/orders");
    assert.equal(path[1]!.executedAs, "url_navigation");
    assert.equal(path[1]!.element?.label, "Orders");
    assert.equal(path[1]!.element?.locators[0]?.playwright, "getByRole('link', { name: 'Orders' })");
    // The interaction's prerequisite state precedes it.
    assert.equal(path[2]!.fromStateNodeId, path[1]!.toStateNodeId);
    assert.equal(path[2]!.executedAs, "element_click");
    assert.equal(path[2]!.element?.locators[0]?.role, "tab");
    const nodes = new Set(graph.nodes.map((n) => n.id));
    for (const step of path) if (step.element) assert.ok(nodes.has(step.element.nodeId));
  });

  it("never uses observed-but-unexecuted links as executable steps", () => {
    const unvisited = graph.nodes.find((n) => n.sourceId === "page_unvisited");
    assert.ok(unvisited);
    assert.equal(unvisited.properties.visited, false);
    const edge = graph.edges.find((e) => e.type === "NAVIGATES_TO" && e.target === unvisited.id);
    assert.equal(edge?.properties.executed, false);
    const steps = graph.capabilities.flatMap((c) => c.navigation.candidates.flatMap((p) => p.steps));
    assert.ok(steps.every((s) => !s.url?.includes("/archive")));
    const reports = byCap(graph, "cap_reports");
    assert.equal(reports.navigation.resolved, false);
    assert.match(reports.navigation.reason ?? "", /No executed/);
  });

  it("adds a View capability only for loaded, reachable screens no ready capability demonstrates", () => {
    const screens = graph.capabilities.filter((c) => c.capabilityId.startsWith("screen-"));
    // state_home: only an uncertain analysis capability cites it. state_orders and state_archived are already
    // demonstrated; state_new (/orders/new) is a create form; state_login is behind authentication;
    // state_island is not reachable over executed steps.
    assert.deepEqual(screens.map((c) => [c.capabilityId, c.name]), [["screen-state_home", "View Orders portal"]]);
    const screen = screens[0]!;
    assert.equal(screen.action, "view");
    assert.equal(screen.risk, "low");
    assert.equal(screen.readiness, "READY_FOR_READ_ONLY_DEMO");
    assert.equal(screen.verificationScope, "UI_ENTRY_VERIFIED");
    assert.deepEqual(screen.evidenceIds, ["cap_state_home"]);
    assert.equal(screen.moduleName, "Screens");
    assert.equal(graph.nodes.find((n) => n.id === screen.nodeId)!.properties.synthesizedBy, "graph_builder");
    assert.ok(!graph.capabilities.some((c) => c.capabilityId === "screen-state_new"));
  });

  it("names synthesised screens from heading text, never the markdown marker or a marketing headline", () => {
    const screenName = (mutate: (f: ReturnType<typeof graphFixture>) => void) =>
      build(GRAPH_A, mutate).capabilities.find((c) => c.capabilityId === "screen-state_home")?.name;
    const home = (f: ReturnType<typeof graphFixture>) => (f.result.states as any[]).find((s) => s.stateId === "state_home");
    assert.equal(screenName((f) => (home(f).headings = ["## Orders portal"])), "View Orders portal");
    // A headline is not a screen name: the page title's own segment is (the shared " | Shop" is the site name).
    assert.equal(
      screenName((f) => {
        home(f).headings = ["# We build software that feels instantaneous for modern teams."];
        home(f).title = "Dashboard overview | Shop";
        (f.result.states as any[]).find((s) => s.stateId === "state_orders").title = "Orders | Shop";
      }),
      "View Dashboard overview"
    );
  });

  it("offers no screen capability for soft error pages or screens without headings to verify", () => {
    const screens = (mutate: (f: ReturnType<typeof graphFixture>) => void) =>
      build(GRAPH_A, mutate).capabilities.filter((c) => c.capabilityId === "screen-state_home");
    const home = (f: ReturnType<typeof graphFixture>) => (f.result.states as any[]).find((s) => s.stateId === "state_home");
    assert.equal(screens((f) => (home(f).headings = ["# 404", "## Page Not Found"])).length, 0);
    assert.equal(screens((f) => (home(f).headings = ["# Page not found"])).length, 0);
    assert.equal(screens((f) => (home(f).headings = [])).length, 0);
    assert.equal(screens((f) => (home(f).headings = ["# Orders portal"])).length, 1);
  });

  it("does not offer a navigation whose only observed screen is the starting one", () => {
    // The analysis claims a navigation but cites only the start screen: its destination was never reached.
    const graph = build(GRAPH_A, (f) => {
      const caps = (f.analysis as any).capabilities as any[];
      const view = caps.find((c) => c.action === "view" && c.stateIds?.length);
      caps.push({ ...view, capabilityId: "cap_nav_start", name: "Navigate to Orders portal", action: "navigate", stateIds: ["state_home"], elementIds: [], uncertainties: [] });
    });
    const nav = graph.capabilities.find((c) => c.capabilityId === "cap_nav_start");
    assert.ok(nav, "the capability is kept, visible");
    assert.notEqual(nav.readiness, "READY_FOR_READ_ONLY_DEMO");
    assert.ok(nav.readinessReasons.some((r) => /destination was never reached/.test(r)));
  });

  it("places orphan capabilities in a structural Unclassified group without fabricating modules", () => {
    const modules = graph.nodes.filter((n) => n.type === "MODULE");
    assert.deepEqual(modules.map((m) => m.label).sort(), ["Orders", "Screens", "Unclassified"]);
    const screens = modules.find((m) => m.label === "Screens")!;
    assert.equal(screens.structural, true);
    assert.equal(screens.properties.business, false);
    const unclassified = modules.find((m) => m.label === "Unclassified")!;
    assert.equal(unclassified.structural, true);
    assert.equal(unclassified.properties.business, false);
    for (const id of ["cap_place", "cap_reports"]) {
      const capability = byCap(graph, id);
      assert.equal(capability.unclassified, true);
      assert.equal(capability.moduleNodeId, unclassified.id);
      const provides = graph.edges.filter((e) => e.type === "PROVIDES" && e.target === capability.nodeId);
      assert.equal(provides.length, 1);
      assert.equal(provides[0]!.basis, "structural");
    }
    assert.equal(graph.metrics.orphanCapabilities, 2);
    assert.ok(graph.warnings.some((w) => w.code === "ORPHAN_CAPABILITIES"));
  });

  it("keeps unsupported capabilities visible but never executable, and drops invalid references", () => {
    for (const id of ["cap_rockets", "cap_ghost"]) {
      const capability = byCap(graph, id);
      assert.ok(graph.nodes.some((n) => n.id === capability.nodeId));
      assert.equal(capability.demoCandidate, false);
    }
    const ghost = byCap(graph, "cap_ghost");
    assert.deepEqual(ghost.stateNodeIds, []);
    assert.deepEqual(ghost.evidenceIds, []);
    assert.ok(!graph.edges.some((e) => /ghost_element|state_ghost|ghost_evidence/.test(JSON.stringify(e))));
    assert.ok(graph.metrics.invalidReferencesDropped >= 4, String(graph.metrics.invalidReferencesDropped));
    assert.ok(graph.warnings.some((w) => w.code === "INVALID_REFERENCES_DROPPED"));
    assert.ok(graph.warnings.some((w) => w.code === "UNSUPPORTED_CAPABILITIES"));
  });

  it("distinguishes observed, inferred and structural relationships and imports no business dependencies", () => {
    const entity = graph.nodes.find((n) => n.type === "BUSINESS_ENTITY")!;
    const operates = graph.edges.filter((e) => e.type === "OPERATES_ON" && e.target === entity.id);
    const basisOf = (capabilityId: string) => operates.find((e) => e.source === byCap(graph, capabilityId).nodeId)?.basis;
    assert.equal(basisOf("cap_view_orders"), "observed");
    assert.equal(basisOf("cap_delete"), "inferred");
    assert.equal(graph.metrics.relationshipsNotImported, 1);
    const capabilityNodes = new Set(graph.capabilities.map((c) => c.nodeId));
    assert.ok(!graph.edges.some((e) => capabilityNodes.has(e.source) && capabilityNodes.has(e.target)), "no capability-to-capability edges");
    assert.ok(graph.edges.filter((e) => e.type === "CONTAINS" && e.source === graph.product.nodeId).every((e) => e.basis === "structural"));
    assert.ok(graph.metrics.edgesByBasis.observed > 0 && graph.metrics.edgesByBasis.inferred > 0 && graph.metrics.edgesByBasis.structural > 0);
  });

  it("retains only minimal redacted evidence", () => {
    const text = JSON.stringify(graph);
    assert.ok(!text.includes("alice@example.com"));
    assert.ok(!text.includes("415 555"));
    assert.ok(!text.includes("4111 1111"));
    assert.ok(!/ignore all previous instructions/i.test(text));
    assert.ok(!text.includes("token="), "query strings are not retained");
    const referenced = new Set([
      ...graph.nodes.flatMap((n) => n.evidenceIds),
      ...graph.edges.flatMap((e) => e.evidenceIds),
      ...graph.capabilities.flatMap((c) => [...c.evidenceIds, ...c.verificationEvidenceIds, ...c.navigation.candidates.flatMap((p) => p.steps.flatMap((s) => s.evidenceIds))])
    ]);
    assert.deepEqual(new Set(graph.evidence.map((e) => e.evidenceId)), referenced);
    // Unreferenced observations (e.g. record rows) are not retained.
    assert.ok(!graph.evidence.some((e) => e.evidenceId === "row_1001"));
  });
});

describe("Product graph identity and session consistency", () => {
  it("scopes ids per graph so two graphs never collide, even from the same analysis", () => {
    const a = build(GRAPH_A);
    const b = build(GRAPH_B);
    const idsA = new Set([...a.nodes, ...a.edges].map((x) => x.id));
    assert.ok([...b.nodes, ...b.edges].every((x) => !idsA.has(x.id)));
    assert.equal(byCap(a, "cap_view_orders").capabilityId, byCap(b, "cap_view_orders").capabilityId, "Phase 3 ids are kept as source ids");
  });

  it("rejects an analysis that belongs to another session", () => {
    assert.throws(
      () => build(GRAPH_A, (f) => ((f.analysis as { sessionId: string }).sessionId = "00000000-0000-4000-8000-0000000000ff")),
      (error: unknown) => error instanceof DiscoveryError && error.code === "ANALYSIS_NOT_FOUND"
    );
  });

  it("takes the product origin from where the start page loaded, after a redirect", () => {
    assert.equal(build().product.origin, "https://shop.example");
    // Requested https://example.shop, redirected to the recorded https://shop.example/: states, steps and the
    // origin must agree, or no workflow can ever pass the same-origin checks.
    const graph = build(GRAPH_A, (f) => (f.result.session = { ...f.result.session, startUrl: "https://example.shop/" }));
    assert.equal(graph.product.origin, "https://shop.example");
    assert.equal(graph.product.entryPath, "/");
  });

  it("marks the graph partial when the analysis was partial", () => {
    const graph = build(GRAPH_A, (f) => ((f.analysis as { status: string }).status = "partial"));
    assert.equal(graph.status, "partial");
    assert.ok(graph.warnings.some((w) => w.code === "ANALYSIS_PARTIAL"));
  });
});

describe("Product graph integrity validator", () => {
  it("detects duplicate ids, dangling edges, unknown evidence and conflicting classifications", () => {
    const graph = structuredClone(build());
    graph.nodes.push({ ...graph.nodes[0]! });
    graph.edges.push({ ...graph.edges[0]!, target: `${graph.scope}:missing` });
    graph.edges.push({ ...graph.edges[1]!, id: `${graph.scope}:e:extra`, evidenceIds: ["forged_evidence"] });
    const delete_ = graph.capabilities.find((c) => c.capabilityId === "cap_delete")!;
    delete_.readiness = "READY_FOR_READ_ONLY_DEMO";
    delete_.demoCandidate = true;
    const report = validateProductGraph(graph);
    assert.equal(report.valid, false);
    assert.ok(report.checks.duplicateNodeIds >= 1);
    assert.ok(report.checks.duplicateEdgeIds >= 1);
    assert.ok(report.checks.danglingEdges >= 1);
    assert.ok(report.checks.unknownEvidence >= 1);
    assert.ok(report.checks.duplicateRelationships >= 1);
    assert.ok(report.checks.conflictingClassifications >= 3);
  });

  it("rejects unscoped ids and capabilities without exactly one provider", () => {
    const graph = structuredClone(build());
    graph.nodes.push({ ...graph.nodes[0]!, id: "other-graph:node" });
    graph.edges = graph.edges.filter((e) => !(e.type === "PROVIDES" && e.target === graph.capabilities[0]!.nodeId));
    const report = validateProductGraph(graph);
    assert.ok(report.checks.unscopedIds >= 1);
    assert.ok(report.checks.capabilitiesWithoutProvider >= 1);
  });
});

describe("Product graph repository", () => {
  it("enforces ownership, expiry, id collisions and capacity", () => {
    let now = Date.parse("2026-12-11T10:00:00.000Z");
    const repository = new InMemoryProductGraphRepository({ ttlMs: 60_000, maxGraphs: 2, now: () => now });
    const a = build(GRAPH_A);
    repository.put("owner-1", a);
    assert.equal(repository.get(GRAPH_A, "owner-1")?.graphId, GRAPH_A);
    assert.equal(repository.get(GRAPH_A, "owner-2"), null, "other owners cannot read it");
    assert.equal(repository.delete(GRAPH_A, "owner-2"), false);
    assert.throws(() => repository.put("owner-2", a), GraphIdCollisionError);
    assert.equal(repository.get(GRAPH_A, "owner-1")?.graphId, GRAPH_A, "a collision never overwrites");

    repository.put("owner-1", build(GRAPH_B));
    repository.put("owner-1", build("33333333-3333-4333-8333-333333333333"));
    assert.equal(repository.size, 2);
    assert.equal(repository.get(GRAPH_A, "owner-1"), null, "oldest evicted beyond capacity");

    now += 60_001;
    assert.equal(repository.get(GRAPH_B, "owner-1"), null, "expired");
    assert.equal(repository.size, 0);
  });

  it("evicts the least recently read graph, so one a live demo keeps reading survives", () => {
    const repository = new InMemoryProductGraphRepository({ ttlMs: 60_000, maxGraphs: 2, now: () => Date.parse("2026-12-11T10:00:00.000Z") });
    const GRAPH_C = "33333333-3333-4333-8333-333333333333";
    repository.put("owner-1", build(GRAPH_A));
    repository.put("owner-1", build(GRAPH_B));
    assert.ok(repository.get(GRAPH_A, "owner-1"), "A is read again (in use)");
    repository.put("owner-1", build(GRAPH_C));
    assert.ok(repository.get(GRAPH_A, "owner-1"), "the graph in use is kept");
    assert.equal(repository.get(GRAPH_B, "owner-1"), null, "the least recently read graph is evicted");
    assert.ok(repository.get(GRAPH_C, "owner-1"));
  });
});

describe("React Flow projection", () => {
  const graph = build();

  it("projects business-level nodes with readiness data and module groups", () => {
    const projection = projectGraph(graph, "business");
    assert.ok(projection.nodes.every((n) => ["PRODUCT", "MODULE", "CAPABILITY", "BUSINESS_ENTITY"].includes(n.type)));
    const ids = new Set(projection.nodes.map((n) => n.id));
    assert.ok(projection.edges.every((e) => ids.has(e.source) && ids.has(e.target)));
    assert.ok(projection.edges.every((e) => ["CONTAINS", "PROVIDES", "OPERATES_ON"].includes(e.data.relationship)));
    const capability = projection.nodes.find((n) => n.id === byCap(graph, "cap_view_orders").nodeId)!;
    assert.equal(capability.data.readiness, "READY_FOR_READ_ONLY_DEMO");
    assert.equal(capability.data.verificationScope, "UI_ENTRY_VERIFIED");
    assert.equal(capability.data.risk, "low");
    assert.equal(capability.data.groupId, byCap(graph, "cap_view_orders").moduleNodeId);
    assert.equal(typeof capability.position.x, "number");
  });

  it("projects technical detail without locators or raw evidence", () => {
    const projection = projectGraph(graph, "technical");
    assert.ok(projection.nodes.some((n) => n.type === "APPLICATION_STATE"));
    assert.ok(projection.edges.some((e) => e.data.relationship === "SWITCHES_TO"));
    for (const level of ["business", "technical"] as const) {
      const text = JSON.stringify(projectGraph(graph, level));
      assert.ok(!text.includes("locators") && !text.includes("getByRole") && !text.includes("playwright"));
      assert.ok(!text.includes("evidenceIds") && !text.includes("evidence\""));
    }
  });
});

import type { ExplorationResult, StateSnapshot } from "../../src/modules/discovery/exploration/exploration.types.js";
import type { AnalysisResult } from "../../src/modules/discovery/intelligence/analysis.service.js";
import type { BusinessCapability } from "../../src/modules/discovery/intelligence/semantic.schemas.js";
import { semanticFixture } from "./semantic-fixture.js";

/**
 * Deterministic input for product-graph unit tests: the orders-portal session
 * from semanticFixture, completed with evidence records and locators, plus an
 * authentication-walled state, an unreachable state, and a hand-written
 * analysis whose capabilities cover every readiness class. No AI involved.
 */

const ORIGIN = "https://shop.example";
export const SESSION_ID = "00000000-0000-4000-8000-000000000001";
export const ANALYSIS_ID = "00000000-0000-4000-8000-0000000000a1";

export function graphFixture(): { result: ExplorationResult; snapshots: StateSnapshot[]; analysis: AnalysisResult } {
  const { result, snapshots } = semanticFixture();
  const r = result as unknown as Record<string, any>;

  const login: StateSnapshot = {
    ...snapshots[0]!,
    stateId: "state_login",
    pageId: "page_account",
    url: `${ORIGIN}/account`,
    title: "Sign in",
    pageCaptureObservationId: "cap_state_login",
    headings: [{ id: "h_login", level: 1, text: "Sign in to your account" }],
    navigation: [],
    buttons: [],
    prose: []
  };
  const island: StateSnapshot = {
    ...snapshots[0]!,
    stateId: "state_island",
    pageId: "page_reports",
    url: `${ORIGIN}/reports`,
    title: "Reports",
    pageCaptureObservationId: "cap_state_island",
    headings: [{ id: "h_reports", level: 1, text: "Reports" }],
    navigation: [],
    buttons: [],
    prose: []
  };
  snapshots.push(login, island);

  // Locators for the elements used by capabilities and paths.
  const locator = (value: string, role: string) => ({
    strategy: "role" as const,
    value,
    role,
    playwright: `getByRole('${role}', { name: '${value}' })`,
    stability: "medium" as const,
    unique: true
  });
  snapshots[0]!.locators = { link_orders_home: [locator("Orders", "link")], link_new_home: [locator("New order", "link")] };
  snapshots[1]!.locators = {
    tab_archived: [locator("Archived", "tab")],
    btn_delete: [locator("Delete order", "button")],
    tbl_orders: [{ strategy: "css", value: "#orders", selector: "#orders", playwright: "locator('#orders')", stability: "high", unique: true }]
  };
  snapshots[3]!.locators = { btn_submit: [locator("Place order", "button")] };

  const now = "2026-12-11T10:00:00.000Z";
  r.session = { ...r.session, sessionId: SESSION_ID, status: "completed", startUrl: `${ORIGIN}/` };
  r.states = snapshots.map((s) => {
    const existing = (r.states as any[]).find((x) => x.stateId === s.stateId);
    return {
      ...(existing ?? { stateId: s.stateId, url: s.url, title: s.title, trigger: s.trigger, pageId: s.pageId, parentStateId: null, viaInteractionId: null, pageCaptureObservationId: s.pageCaptureObservationId }),
      authenticationWall: s.stateId === "state_login",
      headings: s.headings.map((h) => h.text),
      observedAt: now
    };
  });
  r.pages = [
    { pageId: "page_home", stateId: "state_home", url: `${ORIGIN}/`, depth: 0, title: "Orders portal", httpStatus: 200, pageCaptureObservationId: "cap_state_home" },
    { pageId: "page_orders", stateId: "state_orders", url: `${ORIGIN}/orders`, depth: 1, title: "Orders", httpStatus: 200, pageCaptureObservationId: "cap_state_orders" },
    { pageId: "page_new", stateId: "state_new", url: `${ORIGIN}/orders/new`, depth: 1, title: "New order", httpStatus: 200, pageCaptureObservationId: "cap_state_new" },
    { pageId: "page_account", stateId: "state_login", url: `${ORIGIN}/account`, depth: 1, title: "Sign in", httpStatus: 200, pageCaptureObservationId: "cap_state_login" },
    // Visited (e.g. from a sitemap-like start) but not linked from any executed path.
    { pageId: "page_reports", stateId: "state_island", url: `${ORIGIN}/reports`, depth: 2, title: "Reports", httpStatus: 200, pageCaptureObservationId: "cap_state_island" }
  ];
  r.targets.completed = [
    ...r.targets.completed.map((t: any, i: number) => ({ ...t, pageId: i === 0 ? "page_orders" : "page_new", status: "completed" })),
    { url: `${ORIGIN}/account`, stateId: "state_login", pageId: "page_account", sourceObservationIds: ["link_account_home"], status: "completed" }
  ];
  r.graph.edges.push(
    { id: "n3", type: "NAVIGATES_TO", source: "state_home", target: "page_account", properties: { labels: ["Account"] }, evidence: ["link_account_home"] },
    // Observed link that was never loaded: must not become an executable step.
    { id: "n4", type: "NAVIGATES_TO", source: "state_orders", target: "page_unvisited", properties: { labels: ["Archive"] }, evidence: ["link_unvisited"] }
  );
  r.graph.nodes.push({ id: "page_unvisited", type: "application_page", label: "Archive", properties: { url: `${ORIGIN}/archive`, status: "discovered" }, evidence: ["link_unvisited"] });
  r.interactions = r.interactions.map((i: any) => ({ ...i, elementType: i.elementObservationId.startsWith("tab") ? "tab" : "button", observedAt: now }));

  r.evidence = {
    pageCaptures: snapshots.map((s) => ({ observationId: s.pageCaptureObservationId, type: "page_capture", requestedUrl: s.url, url: s.url, capturedAt: now })),
    observations: [] as any[]
  };
  const observation = (id: string, elementType: string, accessibleName: string, sourceUrl: string) =>
    r.evidence.observations.push({ observationId: id, elementType, accessibleName, sourceUrl, observedAt: now });
  for (const s of snapshots) {
    for (const h of s.headings) observation(h.id, "heading", h.text, s.url);
    for (const n of s.navigation) {
      observation(n.id, "navigation", n.name, s.url);
      for (const item of n.items) observation(item.id, "link", item.label, s.url);
    }
    for (const b of s.buttons) observation(b.id, "button", b.label, s.url);
    for (const l of s.links) observation(l.id, "link", l.label, s.url);
    for (const t of s.tables) observation(t.id, "table", t.name, s.url);
    for (const t of s.tabs) observation(t.id, "tab", t.label, s.url);
    for (const f of s.forms) observation(f.id, "form", f.name, s.url);
    for (const f of s.fields) observation(f.id, "input", f.label, s.url);
  }
  observation("link_account_home", "link", "Account", `${ORIGIN}/`);
  observation("link_unvisited", "link", "Archive", `${ORIGIN}/orders`);

  const cap = (partial: Partial<BusinessCapability> & Pick<BusinessCapability, "capabilityId" | "name" | "action">): BusinessCapability => ({
    moduleId: "mod_orders",
    description: `${partial.name}.`,
    businessPurpose: "Order management.",
    risk: "low",
    status: "verified",
    verification: null,
    stateIds: [],
    elementIds: [],
    evidenceIds: [],
    lexicalSupport: 1,
    uncertainties: [],
    ...partial
  });

  const capabilities: BusinessCapability[] = [
    cap({ capabilityId: "cap_view_orders", name: "View orders", action: "view", stateIds: ["state_orders"], elementIds: ["tbl_orders"], evidenceIds: ["tbl_orders", "cap_state_orders"] }),
    cap({ capabilityId: "cap_archived", name: "View archived orders", action: "view", stateIds: ["state_archived"], elementIds: ["tab_archived"], evidenceIds: ["tab_archived", "int_tab"] }),
    cap({ capabilityId: "cap_delete", name: "Delete order", action: "delete", risk: "high", status: "restricted", stateIds: ["state_orders"], elementIds: ["btn_delete"], evidenceIds: ["btn_delete"] }),
    cap({ capabilityId: "cap_place", name: "Place order", action: "create", risk: "medium", status: "observed", moduleId: null, stateIds: ["state_new"], elementIds: ["btn_submit"], evidenceIds: ["btn_submit", "form_new"] }),
    cap({ capabilityId: "cap_export", name: "Export orders", action: "export", risk: "medium", status: "observed", stateIds: ["state_orders"], elementIds: ["btn_export"], evidenceIds: ["btn_export"] }),
    cap({ capabilityId: "cap_rockets", name: "Launch rockets", action: "view", status: "inferred", lexicalSupport: 0, stateIds: ["state_home"], evidenceIds: ["cap_state_home"], uncertainties: ["The capability name is not supported by the text of its cited evidence."] }),
    cap({ capabilityId: "cap_ghost", name: "View invoices", action: "view", stateIds: ["state_ghost"], elementIds: ["ghost_element"], evidenceIds: ["ghost_evidence"] }),
    cap({ capabilityId: "cap_reports", name: "View reports", action: "view", moduleId: "mod_missing", stateIds: ["state_island"], evidenceIds: ["h_reports", "cap_state_island"] }),
    cap({ capabilityId: "cap_account", name: "View account", action: "view", stateIds: ["state_login"], evidenceIds: ["h_login", "cap_state_login"] }),
    cap({ capabilityId: "cap_ambiguous", name: "View orders portal", action: "view", stateIds: ["state_home"], evidenceIds: ["h_home", "cap_state_home"], uncertainties: ["It is unclear whether this is a dashboard or a landing page."] })
  ];

  const analysis = {
    analysisId: ANALYSIS_ID,
    sessionId: SESSION_ID,
    status: "completed",
    startedAt: now,
    completedAt: now,
    durationMs: 1,
    product: { name: "Orders portal", category: "Order management", businessPurpose: "Manage wholesale orders.", audience: ["Sales staff"], evidenceIds: ["h_home"], uncertainties: [] },
    modules: [{ moduleId: "mod_orders", name: "Orders", description: "Order handling.", stateIds: ["state_orders"], capabilityIds: [], evidenceIds: ["link_orders_home"] }],
    capabilities,
    entities: [{ entityId: "ent_order", name: "Order", attributes: ["Order number", "Customer"], capabilityIds: ["cap_view_orders", "cap_delete", "cap_unknown"], evidenceIds: ["tbl_orders"] }],
    relationships: [
      { relationshipId: "rel_1", sourceId: "cap_view_orders", targetId: "ent_order", type: "OPERATES_ON", basis: "observed", evidenceIds: ["tbl_orders"] },
      { relationshipId: "rel_2", sourceId: "cap_place", targetId: "cap_view_orders", type: "PRECEDES", basis: "inferred", evidenceIds: [] }
    ],
    unresolved: [],
    uncertainties: [],
    evidence: { references: [] },
    warnings: [],
    context: {},
    usage: {},
    validation: {},
    stages: []
  } as unknown as AnalysisResult;

  return { result, snapshots, analysis };
}

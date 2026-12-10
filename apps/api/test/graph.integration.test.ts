import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { MockProvider } from "./helpers/mock-ai.js";
import { startSyntheticApp, type SyntheticApp } from "./helpers/synthetic-app.js";
import { PERSONAL_EMAIL, PERSONAL_PHONE, startSyntheticClinic, type SyntheticClinic } from "./helpers/synthetic-clinic.js";
import { createTestResolver, startTestApi, testEnvironment, type TestApi } from "./helpers/test-env.js";

/**
 * Phase 4 end-to-end: real Chromium exploration of two structurally different
 * synthetic apps -> semantic analysis with a deterministic MOCK provider ->
 * Product Capability Graph over the API. No cloud AI calls; graph
 * construction itself makes no AI calls at all.
 */

const KEY_A = "graph-key-a-0123456789abcdefgh";
const KEY_B = "graph-key-b-0123456789abcdefgh";
const A = { authorization: `Bearer ${KEY_A}` };
const B = { "x-api-key": KEY_B };

describe("Product Capability Graph API (mocked AI, real exploration)", { timeout: 300_000 }, () => {
  let app: SyntheticApp;
  let clinic: SyntheticClinic;
  let api: TestApi;
  const provider = new MockProvider();
  const sessions: Record<string, { sessionId: string; analysisId: string }> = {};
  const graphs: Record<string, any> = {};

  before(async () => {
    app = await startSyntheticApp();
    clinic = await startSyntheticClinic();
    api = await startTestApi(
      testEnvironment(app.port, {
        DISCOVERY_ALLOWED_PORTS: `80,443,${app.port},${clinic.port}`,
        DISCOVERY_API_KEYS: `${KEY_A},${KEY_B}`,
        DISCOVERY_EXPLORE_RATE_LIMIT_PER_MINUTE: "100",
        DISCOVERY_ANALYZE_RATE_LIMIT_PER_MINUTE: "100",
        DISCOVERY_GRAPH_RATE_LIMIT_PER_MINUTE: "12"
      }),
      createTestResolver(),
      { aiProvider: provider }
    );
    for (const [name, url] of [["workspace", `${app.origin}/app/`], ["clinic", `${clinic.origin}/dashboard`]] as const) {
      const explored = await api.explore({ url, options: { maxPages: 10, maxDepth: 2 } }, A);
      assert.equal(explored.status, 200, explored.text);
      const sessionId = explored.body.data.session.sessionId;
      const analysed = await api.analyze({ sessionId }, A);
      assert.equal(analysed.status, 200, analysed.text);
      sessions[name] = { sessionId, analysisId: analysed.body.data.analysisId };
    }
    const callsBefore = provider.calls.length;
    for (const name of ["workspace", "clinic"]) {
      const response = await api.graph({ ...sessions[name], displayName: `${name} demo` }, A);
      assert.equal(response.status, 201, response.text);
      graphs[name] = response.body.data;
    }
    assert.equal(provider.calls.length, callsBefore, "graph construction makes no AI calls");
  });

  after(async () => {
    await api?.close();
    await app?.close();
    await clinic?.close();
  });

  it("builds a valid, session-consistent graph for both applications", () => {
    for (const name of ["workspace", "clinic"]) {
      const graph = graphs[name];
      assert.equal(graph.integrity.valid, true, graph.integrity.errors.join("\n"));
      assert.equal(graph.sessionId, sessions[name]!.sessionId);
      assert.equal(graph.analysisId, sessions[name]!.analysisId);
      assert.equal(graph.product.displayName, `${name} demo`);
      const types = new Set(graph.nodes.map((n: any) => n.type));
      for (const type of ["PRODUCT", "MODULE", "CAPABILITY", "APPLICATION_PAGE", "APPLICATION_STATE", "UI_ELEMENT", "OBSERVATION", "INTERACTION"]) {
        assert.ok(types.has(type), `${name}: no ${type}`);
      }
      const ids = new Set(graph.nodes.map((n: any) => n.id));
      assert.equal(ids.size, graph.nodes.length);
      for (const edge of graph.edges) assert.ok(ids.has(edge.source) && ids.has(edge.target));
      assert.ok(graph.nodes.every((n: any) => n.id.startsWith(`${graph.scope}:`)));
      assert.equal(graph.storage.survivesRestart, false);
      assert.ok(graph.metrics.capabilities > 0);
      assert.ok(!JSON.stringify(graph).includes("locators"), "graph responses carry no locators");
    }
    assert.ok(graphs.clinic.nodes.some((n: any) => n.type === "BUSINESS_ENTITY"));
    assert.notEqual(graphs.workspace.scope, graphs.clinic.scope);
  });

  it("only offers low-risk read-only capabilities with executed paths as demo candidates", () => {
    for (const name of ["workspace", "clinic"]) {
      const graph = graphs[name];
      const candidates = graph.capabilities.filter((c: any) => c.demoCandidate);
      assert.ok(candidates.length > 0, `${name}: no demo candidates`);
      for (const capability of candidates) {
        assert.equal(capability.readiness, "READY_FOR_READ_ONLY_DEMO");
        assert.ok(["view", "navigate"].includes(capability.action));
        assert.equal(capability.risk, "low");
        assert.equal(capability.navigation.resolved, true);
        assert.notEqual(capability.verificationScope, "NOT_EXECUTED");
      }
      assert.ok(graph.capabilities.every((c: any) => c.verificationScope !== "BUSINESS_OUTCOME_VERIFIED"));
    }
    const clinicByName = (pattern: RegExp) => graphs.clinic.capabilities.find((c: any) => pattern.test(c.name));
    for (const pattern of [/export/i, /cancel/i]) {
      const capability = clinicByName(pattern);
      assert.ok(capability, String(pattern));
      assert.equal(capability.readiness, "BLOCKED_BY_POLICY");
      assert.equal(capability.demoCandidate, false);
      assert.equal(capability.status, "restricted", "Phase 3 status is preserved");
    }
  });

  it("does not leak personal data from the explored application", async () => {
    const text = JSON.stringify(graphs.clinic);
    assert.ok(!text.includes(PERSONAL_EMAIL));
    assert.ok(!text.includes(PERSONAL_PHONE));
    // Record-row links carry person names: they are kept only as "[record link]"
    // with structural locators, also in the technical capability detail.
    const details = await Promise.all(
      graphs.clinic.capabilities.map((c: any) => api.get(`/graph/${graphs.clinic.graphId}/capabilities/${encodeURIComponent(c.nodeId)}`, A))
    );
    const technical = await api.get(`/graph/${graphs.clinic.graphId}/projection?level=technical`, A);
    for (const body of [text, technical.text, ...details.map((d) => d.text)]) {
      for (const name of ["A. Patel", "L. Chen", "M. Okafor", "R. Silva"]) assert.ok(!body.includes(name), name);
    }
    const recordStep = details
      .flatMap((d) => d.body.data.capability.navigation.candidates.flatMap((c: any) => c.steps))
      .find((s: any) => s.element?.label === "[record link]");
    assert.ok(recordStep, "a path through a record link exists");
    assert.ok(recordStep.element.locators.every((l: any) => ["testId", "css", "cssPath"].includes(l.strategy)));
  });

  it("returns capability detail with navigation candidates, locators, evidence and restrictions", async () => {
    const capability = graphs.clinic.capabilities.find((c: any) => c.demoCandidate && c.navigation.shortestPathSteps >= 2);
    assert.ok(capability);
    const response = await api.get(`/graph/${graphs.clinic.graphId}/capabilities/${encodeURIComponent(capability.nodeId)}`, A);
    assert.equal(response.status, 200, response.text);
    const detail = response.body.data;
    const steps = detail.capability.navigation.candidates[0].steps;
    assert.equal(steps[0].action, "open_start_url");
    assert.ok(steps.slice(1).every((s: any) => ["navigate", "expand", "switch_tab"].includes(s.action)));
    assert.ok(steps.some((s: any) => s.element && s.element.locators.length > 0), "ranked locators are resolved");
    assert.ok(detail.states.length > 0);
    assert.ok(detail.evidence.length > 0);
    assert.ok(detail.evidence.every((e: any) => ["page_capture", "element", "interaction"].includes(e.kind)));

    const restricted = graphs.clinic.capabilities.find((c: any) => c.readiness === "BLOCKED_BY_POLICY");
    const blocked = await api.get(`/graph/${graphs.clinic.graphId}/capabilities/${encodeURIComponent(restricted.capabilityId)}`, A);
    assert.equal(blocked.status, 200, "the Phase 3 capability id is accepted too");
    assert.ok(blocked.body.data.capability.restrictions.length > 0);

    const missing = await api.get(`/graph/${graphs.clinic.graphId}/capabilities/cap_nope`, A);
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, "CAPABILITY_NOT_FOUND");
  });

  it("filters capabilities by readiness, risk, verification scope and module", async () => {
    const id = graphs.clinic.graphId;
    const ready = await api.get(`/graph/${id}/capabilities?readiness=READY_FOR_READ_ONLY_DEMO`, A);
    assert.equal(ready.status, 200);
    assert.ok(ready.body.data.total > 0);
    assert.ok(ready.body.data.capabilities.every((c: any) => c.demoCandidate));
    const risky = await api.get(`/graph/${id}/capabilities?risk=low&verificationScope=UI_ENTRY_VERIFIED`, A);
    assert.ok(risky.body.data.capabilities.every((c: any) => c.risk === "low" && c.verificationScope === "UI_ENTRY_VERIFIED"));
    const moduleName = graphs.clinic.capabilities.find((c: any) => !c.unclassified).moduleName;
    const byModule = await api.get(`/graph/${id}/capabilities?module=${encodeURIComponent(moduleName)}`, A);
    assert.ok(byModule.body.data.total > 0);
    assert.ok(byModule.body.data.capabilities.every((c: any) => c.moduleName === moduleName));
    for (const query of ["risk=extreme", "readiness=READY", "unknown=1"]) {
      const bad = await api.get(`/graph/${id}/capabilities?${query}`, A);
      assert.equal(bad.status, 400, query);
      assert.equal(bad.body.error.code, "INVALID_REQUEST");
    }
  });

  it("serves business and technical React Flow projections without locators or evidence", async () => {
    const id = graphs.workspace.graphId;
    const business = await api.get(`/graph/${id}/projection`, A);
    assert.equal(business.status, 200);
    assert.equal(business.body.data.level, "business");
    assert.ok(business.body.data.nodes.every((n: any) => ["PRODUCT", "MODULE", "CAPABILITY", "BUSINESS_ENTITY"].includes(n.type)));
    const technical = await api.get(`/graph/${id}/projection?level=technical`, A);
    assert.ok(technical.body.data.nodes.length > business.body.data.nodes.length);
    for (const text of [business.text, technical.text]) {
      assert.ok(!text.includes("locators") && !text.includes("playwright") && !text.includes("evidenceIds"));
    }
    const node = business.body.data.nodes.find((n: any) => n.type === "CAPABILITY");
    assert.ok(node.data.readiness && node.data.verificationScope && node.data.risk);
    assert.equal((await api.get(`/graph/${id}/projection?level=everything`, A)).status, 400);
  });

  it("enforces authentication and ownership on every graph request", async () => {
    const id = graphs.clinic.graphId;
    assert.equal((await api.get(`/graph/${id}`)).status, 401);
    assert.equal((await api.get(`/graph/${id}`, A)).status, 200);
    for (const path of [`/graph/${id}`, `/graph/${id}/capabilities`, `/graph/${id}/projection`, `/graph/${id}/capabilities/x`]) {
      const response = await api.get(path, B);
      assert.equal(response.status, 404, path);
      assert.equal(response.body.error.code, "GRAPH_NOT_FOUND", path);
    }
    assert.equal((await api.get(`/graph/not-a-uuid`, A)).status, 400);
  });

  it("rejects cross-session, foreign and client-supplied inputs", async () => {
    // Analysis of one session paired with another session.
    const mismatched = await api.graph({ sessionId: sessions.workspace!.sessionId, analysisId: sessions.clinic!.analysisId }, A);
    assert.equal(mismatched.status, 404);
    assert.equal(mismatched.body.error.code, "ANALYSIS_NOT_FOUND");
    // Another client's session.
    const foreign = await api.graph(sessions.clinic!, B);
    assert.equal(foreign.status, 404);
    assert.equal(foreign.body.error.code, "SESSION_NOT_FOUND");
    // Client-generated graph content is not accepted.
    for (const body of [
      { ...sessions.clinic, nodes: [{ id: "x" }] },
      { ...sessions.clinic, evidence: [] },
      { ...sessions.clinic, displayName: "a\u0007b" },
      { ...sessions.clinic, displayName: "x".repeat(81) },
      { sessionId: sessions.clinic!.sessionId }
    ]) {
      const response = await api.graph(body, A);
      assert.equal(response.status, 400, JSON.stringify(body).slice(0, 80));
    }
  });

  it("keeps graphs after the discovery session expires, with unique ids per build", async () => {
    const again = await api.graph(sessions.clinic!, A);
    assert.equal(again.status, 201);
    assert.notEqual(again.body.data.graphId, graphs.clinic.graphId);
    const firstIds = new Set(graphs.clinic.nodes.map((n: any) => n.id));
    assert.ok(again.body.data.nodes.every((n: any) => !firstIds.has(n.id)));

    api.module.sessionStore.clear();
    const response = await api.get(`/graph/${graphs.clinic.graphId}`, A);
    assert.equal(response.status, 200, "graphs have their own lifecycle");
    assert.equal((await api.graph(sessions.clinic!, A)).body.error.code, "SESSION_NOT_FOUND");
  });

  it("rate-limits graph creation", async () => {
    let limited = null;
    for (let i = 0; i < 15 && !limited; i += 1) {
      const response = await api.graph(sessions.clinic!, A);
      if (response.status === 429) limited = response;
    }
    assert.ok(limited, "expected a 429");
    assert.equal(limited.body.error.code, "RATE_LIMITED");
  });
});

describe("Product Capability Graph API: production lockout", () => {
  it("is disabled in production without API keys", async () => {
    const env = testEnvironment(4000, { NODE_ENV: "production" });
    delete env.DISCOVERY_PRIVATE_NETWORK_EXCEPTIONS;
    const api = await startTestApi(env, createTestResolver(), { aiProvider: new MockProvider() });
    try {
      for (const response of [
        await api.graph({ sessionId: "6f1c2a7e-1111-4222-8333-444455556666", analysisId: "6f1c2a7e-1111-4222-8333-444455556667" }),
        await api.get("/graph/6f1c2a7e-1111-4222-8333-444455556666")
      ]) {
        assert.equal(response.status, 503);
        assert.equal(response.body.error.code, "ENDPOINT_DISABLED");
      }
    } finally {
      await api.close();
    }
  });
});

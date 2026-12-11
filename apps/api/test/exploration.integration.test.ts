import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { startSyntheticApp, type SyntheticApp } from "./helpers/synthetic-app.js";
import { createTestResolver, startTestApi, testEnvironment, type TestApi } from "./helpers/test-env.js";

/**
 * Phase 2 end-to-end tests: real HTTP API -> real Chromium -> egress proxy ->
 * synthetic multi-page application. No mocked browser and no mocked results.
 */

const KEY = "test-key-0123456789abcdefghijkl";

function pathOf(url: string): string {
  const parsed = new URL(url);
  return parsed.pathname + parsed.search + parsed.hash;
}

function assertClean(api: TestApi): void {
  const stats = api.module.browserManager.stats;
  assert.equal(stats.activeSessions, 0, "no active sessions");
  assert.equal(stats.openContexts, 0, "no tracked contexts");
  assert.equal(api.module.browserManager.currentBrowser?.contexts().length ?? 0, 0, "no live contexts");
}

async function waitForClean(api: TestApi, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      assertClean(api);
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

describe("Exploration API: full exploration of the synthetic application", { timeout: 240_000 }, () => {
  let app: SyntheticApp;
  let api: TestApi;
  let data: any;
  let raw: string;
  const byPath = (list: any[]) => new Map<string, any>(list.map((item) => [pathOf(item.url), item]));

  before(async () => {
    app = await startSyntheticApp();
    api = await startTestApi(testEnvironment(app.port), createTestResolver());
    const response = await api.explore({ url: `${app.origin}/app/`, options: { maxPages: 30, maxDepth: 3, timeoutMs: 90_000 } });
    assert.equal(response.status, 200, response.text);
    data = response.body.data;
    raw = response.text;
  });

  after(async () => {
    await api?.close();
    await app?.close();
  });

  it("returns session metadata, the effective budget and a stop reason", () => {
    const { session } = data;
    assert.match(session.sessionId, /^[0-9a-f-]{36}$/);
    assert.equal(session.startUrl, `${app.origin}/app/`);
    assert.equal(session.stopReason, "queue_exhausted");
    assert.equal(session.status, "partial", "failed targets make the result partial");
    assert.deepEqual(session.budget.effective, { maxPages: 30, maxDepth: 3, timeoutMs: 90_000, maxInteractionsPerPage: 5, maxRetries: 1 });
    assert.deepEqual(session.budget.clamped, []);
    assert.ok(session.durationMs > 0 && Date.parse(session.startedAt) <= Date.parse(session.completedAt));
    assert.equal(data.targets.pending.length, 0);
  });

  it("explores multiple pages, primary navigation first", () => {
    const visited = data.pages.map((p: any) => pathOf(p.url));
    assert.equal(visited[0], "/app/");
    assert.deepEqual(visited.slice(1, 4), ["/app/products", "/app/reports", "/app/settings"]);
    for (const path of ["/app/help", "/app/about", "/app/products/1", "/app/reports/annual", "/app/reports/annual/q1"]) {
      assert.ok(visited.includes(path), `${path} visited`);
    }
    const products = data.pages.find((p: any) => pathOf(p.url) === "/app/products");
    assert.equal(products.httpStatus, 200);
    assert.equal(products.depth, 1);
    assert.equal(products.title, "Products");
  });

  it("follows cycles without revisiting pages", () => {
    const keys = data.pages.map((p: any) => pathOf(p.url));
    assert.equal(new Set(keys).size, keys.length, "each URL is explored once");
    const homeRequests = app.requests.filter((r) => r.path === "/app/" && r.method === "GET");
    assert.equal(homeRequests.length, 1, "home page (linked from every page) is loaded once");
  });

  it("explores SPA hash routes as same-document navigations", () => {
    const pages = byPath(data.pages);
    const profile = pages.get("/app/spa#/profile");
    assert.ok(profile, "hash route visited");
    assert.equal(profile.sameDocumentNavigation, true);
    assert.equal(profile.httpStatus, null);
    const state = data.states.find((s: any) => s.stateId === profile.stateId);
    assert.deepEqual(state.headings, ["# Profile view"], "delayed client-side render was awaited");
  });

  it("detects duplicate states rendered under different URLs", () => {
    const completed = byPath(data.targets.completed);
    const about = completed.get("/app/about");
    const aboutUs = completed.get("/app/about-us");
    assert.ok(about && aboutUs);
    assert.equal(aboutUs.duplicateOfStateId, about.stateId);
    const aboutState = data.states.find((s: any) => s.stateId === about.stateId);
    assert.ok(aboutState.aliasUrls.some((u: string) => pathOf(u) === "/app/about-us"));

    const dashboard = completed.get("/app/spa#/dashboard");
    assert.equal(dashboard.duplicateOfStateId, completed.get("/app/spa").stateId, "default hash route equals the SPA entry state");
    assert.ok(data.coverage.duplicateStatesDetected >= 2);

    const targetUrls = [...data.targets.completed, ...data.targets.failed, ...data.targets.skipped].map((t: any) => t.url);
    assert.ok(!targetUrls.some((u: string) => u.includes("utm_source")), "tracking parameters are normalised out of targets");
    assert.ok(!app.requests.some((r) => r.path.includes("utm_source")), "the tracking variant was never loaded separately");
  });

  it("keeps distinct records distinct but limits repeated URL patterns", () => {
    const states = new Set(["/app/products/1", "/app/products/2", "/app/products/3"].map((p) => byPath(data.pages).get(p).stateId));
    assert.equal(states.size, 3);
    const skipped = byPath(data.targets.skipped);
    assert.equal(skipped.get("/app/products/4").skipReason, "url_pattern_limit");
    assert.equal(skipped.get("/app/products/5").skipReason, "url_pattern_limit");
  });

  it("enforces the depth limit", () => {
    const detail = byPath(data.targets.skipped).get("/app/reports/annual/q1/detail");
    assert.equal(detail.skipReason, "depth_limit");
    assert.equal(detail.depth, 4);
    assert.equal(data.coverage.maxDepthReached, 3);
    assert.ok(!app.requests.some((r) => r.path === "/app/reports/annual/q1/detail"));
  });

  it("records broken links, timeouts, redirect loops and blocked redirects as failed targets, keeping partial results", () => {
    const failed = byPath(data.targets.failed);
    assert.equal(failed.get("/app/broken").errorCode, "TARGET_HTTP_ERROR");
    assert.equal(failed.get("/app/broken").httpStatus, 404);
    assert.equal(failed.get("/app/broken").attempts, 1, "HTTP errors are not retried");
    assert.equal(failed.get("/app/slow").errorCode, "NAVIGATION_TIMEOUT");
    assert.equal(failed.get("/app/slow").attempts, 2, "timeouts are retried once");
    assert.equal(failed.get("/app/loop").errorCode, "TARGET_UNREACHABLE");
    assert.equal(failed.get("/app/loop").attempts, 1, "redirect loops are not retried");
    assert.equal(failed.get("/app/out").errorCode, "REDIRECT_NOT_AUTHORISED");
    assert.equal(failed.get("/app/out").attempts, 1, "policy denials are not retried");
    assert.ok(!app.requests.some((r) => r.host.startsWith("other.test")), "off-domain redirect target never contacted");
    assert.ok(data.warnings.some((w: any) => w.code === "NAVIGATION_FAILED"));
    assert.ok(data.pages.length >= 10, "other pages kept");
  });

  it("never follows unsafe, download or external links", () => {
    const skipped = byPath(data.targets.skipped);
    assert.equal(skipped.get("/app/logout").skipReason, "unsafe_target");
    assert.equal(skipped.get("/app/items/7/remove").skipReason, "unsafe_target");
    assert.equal(skipped.get("/app/files/guide.pdf").skipReason, "download");
    for (const path of ["/app/logout", "/app/items/7/remove", "/app/files/guide.pdf"]) {
      assert.ok(!app.requests.some((r) => r.path === path), `${path} never requested`);
    }
    const all = [...data.targets.completed, ...data.targets.failed, ...data.targets.skipped];
    assert.ok(!all.some((t: any) => t.url.includes("external.example")), "external links are not targets");
  });

  it("expands menus, disclosures and tabs through the structural allow-list", () => {
    const executed = new Map<string, any>(
      data.interactions.filter((i: any) => i.decision === "executed").map((i: any) => [i.elementLabel, i])
    );
    for (const [label, action] of [["More", "expand"], ["FAQ", "expand"], ["Activity", "switch_tab"]] as const) {
      const record = executed.get(label);
      assert.ok(record, `${label} executed`);
      assert.equal(record.action, action);
      assert.equal(record.stateChanged, true);
      assert.equal(record.effectObserved, true);
      assert.equal(record.urlChanged, false);
      const state = data.states.find((s: any) => s.stateId === record.resultStateId);
      assert.equal(state.trigger, "interaction");
      assert.equal(state.viaInteractionId, record.interactionId);
      assert.equal(state.parentStateId, record.stateId);
    }
    assert.ok(data.coverage.statesFromInteraction >= 3);
  });

  it("blocks risky, form-bound and unknown controls before clicking them", () => {
    const blocked = new Map<string, any>(
      data.interactions.filter((i: any) => i.decision === "blocked").map((i: any) => [i.elementLabel, i])
    );
    assert.equal(blocked.get("Delete workspace")?.reason, "risky_label");
    assert.equal(blocked.get("Advanced")?.reason, "form_control");
    assert.equal(blocked.get("Refresh")?.reason, "unknown_action");
    assert.ok(!app.requests.some((r) => r.path === "/app/api/delete-workspace"), "blocked control never fired");
  });

  it("contains side effects of allowed interactions: mutations and navigations are blocked", () => {
    const details = data.interactions.find((i: any) => i.elementLabel === "Details");
    assert.equal(details.mutationRequestsBlocked, 1, "POST fired by a disclosure is blocked");
    const panel = data.interactions.find((i: any) => i.elementLabel === "Panel");
    assert.equal(panel.navigationAttemptsBlocked, 1, "navigation fired by a disclosure is blocked");
    assert.equal(panel.urlChanged, false);
    assert.equal(panel.stateChanged, false);

    assert.deepEqual(app.requests.filter((r) => r.method !== "GET"), [], "the server never received a mutating request");
    assert.ok(!app.requests.some((r) => r.path.startsWith("/app/api/")), "no API side effects reached the server");
    assert.ok(!app.requests.some((r) => r.path === "/app/settings?from=click"), "interaction-triggered navigation never reached the server");
    const warning = data.warnings.find((w: any) => w.code === "MUTATION_REQUESTS_BLOCKED");
    assert.ok(warning);
    assert.deepEqual(warning.details.requests, [`POST ${app.origin}/app/api/mutate`]);
  });

  it("builds an evidence-backed graph whose references all resolve", () => {
    const { nodes, edges } = data.graph;
    const evidenceIds = new Set<string>([
      ...data.evidence.observations.map((o: any) => o.observationId),
      ...data.evidence.pageCaptures.map((c: any) => c.observationId),
      ...data.interactions.map((i: any) => i.interactionId)
    ]);
    const nodeIds = new Set(nodes.map((n: any) => n.id));
    assert.equal(nodeIds.size, nodes.length, "node ids are unique");

    for (const node of nodes) {
      assert.ok(node.evidence.length > 0, `node ${node.id} has evidence`);
      for (const id of node.evidence) assert.ok(evidenceIds.has(id), `node ${node.id} evidence ${id} exists`);
    }
    for (const edge of edges) {
      assert.ok(nodeIds.has(edge.source) && nodeIds.has(edge.target), `edge ${edge.id} endpoints exist`);
      assert.ok(edge.evidence.length > 0, `edge ${edge.id} has evidence`);
      for (const id of edge.evidence) assert.ok(evidenceIds.has(id), `edge ${edge.id} evidence ${id} exists`);
    }

    assert.deepEqual(new Set(nodes.map((n: any) => n.type)), new Set(["application_page", "application_state", "navigation_group", "interactive_element"]));
    assert.deepEqual(new Set(edges.map((e: any) => e.type)), new Set(["NAVIGATES_TO", "CONTAINS", "EXPANDS_TO", "SWITCHES_TO", "OBSERVED_ON"]));

    for (const state of data.states) {
      assert.ok(nodeIds.has(state.stateId), `state ${state.stateId} in graph`);
      assert.ok(evidenceIds.has(state.pageCaptureObservationId));
    }
  });

  it("distinguishes observed navigation from executed navigation", () => {
    const { nodes, edges } = data.graph;
    const pageNode = (path: string) => nodes.find((n: any) => n.type === "application_page" && pathOf(n.properties.url) === path);
    const homeState = data.pages[0].stateId;
    const edgeTo = (path: string) => edges.find((e: any) => e.type === "NAVIGATES_TO" && e.source === homeState && e.target === pageNode(path)?.id);

    const logout = edgeTo("/app/logout");
    assert.equal(logout.properties.navigationExecuted, false);
    assert.equal(logout.properties.targetStatus, "skipped");
    assert.equal(logout.properties.skipReason, "unsafe_target");

    const products = edgeTo("/app/products");
    assert.equal(products.properties.navigationExecuted, true);
    assert.equal(products.properties.targetStatus, "completed");

    const navEdges = edges.filter((e: any) => e.type === "NAVIGATES_TO");
    assert.ok(navEdges.every((e: any) => typeof e.properties.navigationExecuted === "boolean"));

    const interactionEdges = edges.filter((e: any) => e.type === "EXPANDS_TO" || e.type === "SWITCHES_TO");
    for (const edge of interactionEdges) {
      assert.ok(data.interactions.some((i: any) => i.interactionId === edge.properties.interactionId && i.decision === "executed"));
    }
  });

  it("reports coverage consistent with the result", () => {
    const { coverage } = data;
    assert.equal(coverage.pagesVisited, data.pages.length);
    assert.equal(coverage.statesDiscovered, data.states.length);
    assert.equal(coverage.targetsCompleted, data.targets.completed.length);
    assert.equal(coverage.targetsFailed, data.targets.failed.length);
    assert.equal(coverage.targetsSkipped, data.targets.skipped.length);
    assert.equal(coverage.interactionsExecuted, data.interactions.filter((i: any) => i.decision === "executed").length);
    assert.ok(coverage.navigationCoverage > 0 && coverage.navigationCoverage <= 1);
  });

  it("does not leak internals and releases the browser", () => {
    assert.doesNotMatch(raw, /node_modules|playwright|\bat .+\.(ts|js):\d+/i);
    assertClean(api);
  });
});

describe("Exploration API: budgets, limits and resilience", { timeout: 240_000 }, () => {
  let app: SyntheticApp;
  let api: TestApi;
  const start = () => `${app.origin}/app/`;

  before(async () => {
    app = await startSyntheticApp();
    api = await startTestApi(
      testEnvironment(app.port, {
        DISCOVERY_EXPLORE_MAX_PAGES_LIMIT: "4",
        DISCOVERY_EXPLORE_DEFAULT_MAX_PAGES: "4",
        DISCOVERY_EXPLORE_RATE_LIMIT_PER_MINUTE: "100"
      }),
      createTestResolver()
    );
  });

  after(async () => {
    await api?.close();
    await app?.close();
  });

  it("stops at the page budget and returns pending targets", async () => {
    const response = await api.explore({ url: start(), options: { maxPages: 3, maxInteractionsPerPage: 0 } });
    assert.equal(response.status, 200, response.text);
    const data = response.body.data;
    assert.equal(data.session.stopReason, "page_budget_exhausted");
    assert.equal(data.session.status, "budget_exhausted");
    assert.equal(data.coverage.navigationAttempts, 3);
    assert.ok(data.pages.length <= 3);
    assert.ok(data.targets.pending.length > 0, "unexplored targets are reported as pending");
    assert.equal(data.interactions.filter((i: any) => i.decision === "executed").length, 0, "interaction budget of 0 respected");
    assertClean(api);
  });

  it("clamps client budgets to the server limits", async () => {
    const response = await api.explore({ url: start(), options: { maxPages: 500, maxDepth: 50, maxInteractionsPerPage: 0 } });
    assert.equal(response.status, 200, response.text);
    const { session, coverage, warnings } = response.body.data;
    assert.deepEqual(session.budget.clamped.sort(), ["maxDepth", "maxPages"]);
    assert.equal(session.budget.effective.maxPages, 4);
    assert.equal(session.budget.effective.maxDepth, 5);
    assert.ok(coverage.navigationAttempts <= 4);
    assert.ok(warnings.some((w: any) => w.code === "BUDGET_CLAMPED"));
  });

  it("explores only the start page at depth 0", async () => {
    const response = await api.explore({ url: start(), options: { maxDepth: 0, maxInteractionsPerPage: 0 } });
    assert.equal(response.status, 200, response.text);
    const data = response.body.data;
    assert.equal(data.pages.length, 1);
    assert.equal(data.session.stopReason, "queue_exhausted");
    assert.ok(data.targets.skipped.some((t: any) => t.skipReason === "depth_limit"));
  });

  it("stops at the total time budget with partial results", async () => {
    const response = await api.explore({ url: start(), options: { timeoutMs: 5_000, maxPages: 4 } });
    assert.equal(response.status, 200, response.text);
    const data = response.body.data;
    assert.equal(data.session.stopReason, "time_budget_exhausted");
    assert.equal(data.session.status, "budget_exhausted");
    assert.ok(data.pages.length >= 1, "start page kept");
    assert.ok(data.session.durationMs < 9_000, `time budget respected (${data.session.durationMs} ms)`);
    assertClean(api);
  });

  it("reports authentication_required when the start page is a sign-in wall", async () => {
    const response = await api.explore({ url: `${app.origin}/app/login`, options: { maxInteractionsPerPage: 0 } });
    assert.equal(response.status, 200, response.text);
    const data = response.body.data;
    assert.equal(data.session.status, "authentication_required");
    assert.equal(data.states[0].authenticationWall, true);
    assert.ok(!app.requests.some((r) => r.path === "/app/session"), "login form never submitted");
  });

  it("fails cleanly when the start page cannot be explored", async () => {
    const response = await api.explore({ url: `${app.origin}/app/broken` });
    assert.equal(response.status, 502, response.text);
    assert.equal(response.body.success, false);
    assert.equal(response.body.error.code, "TARGET_HTTP_ERROR");
    assert.match(response.body.sessionId, /^[0-9a-f-]{36}$/);
    assertClean(api);
  });

  it("rejects a concurrent exploration with RESOURCE_EXHAUSTED", async () => {
    const first = api.explore({ url: start(), options: { maxInteractionsPerPage: 0 } });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const second = await api.explore({ url: start() });
    assert.equal(second.status, 503, second.text);
    assert.equal(second.body.error.code, "RESOURCE_EXHAUSTED");
    assert.equal(second.headers.get("retry-after"), "30");
    assert.equal((await first).status, 200);
    assertClean(api);
  });

  it("cancels the exploration and releases the browser when the client disconnects", async () => {
    const controller = new AbortController();
    const request = fetch(`${api.baseUrl}/api/v1/discovery/explore`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: start(), options: { maxPages: 4, timeoutMs: 60_000 } }),
      signal: controller.signal
    }).catch((error: Error) => error);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    controller.abort();
    assert.ok((await request) instanceof Error);
    await waitForClean(api);
    const next = await api.explore({ url: start(), options: { maxPages: 1 } });
    assert.equal(next.status, 200, "the exploration slot is released");
  });
});

describe("Exploration API: request validation and SSRF protection", { timeout: 120_000 }, () => {
  let app: SyntheticApp;
  let api: TestApi;

  before(async () => {
    app = await startSyntheticApp();
    api = await startTestApi(testEnvironment(app.port, { DISCOVERY_EXPLORE_RATE_LIMIT_PER_MINUTE: "100" }), createTestResolver());
  });

  after(async () => {
    await api?.close();
    await app?.close();
  });

  const invalidBodies: Array<[string, unknown]> = [
    ["missing url", {}],
    ["unknown top-level field", { url: "http://allowed.test/", depth: 3 }],
    ["unknown option", { url: "http://allowed.test/", options: { followExternal: true } }],
    ["maxPages 0", { url: "http://allowed.test/", options: { maxPages: 0 } }],
    ["fractional depth", { url: "http://allowed.test/", options: { maxDepth: 1.5 } }],
    ["timeout too small", { url: "http://allowed.test/", options: { timeoutMs: 100 } }],
    ["string option", { url: "http://allowed.test/", options: { maxPages: "5" } }]
  ];
  for (const [name, body] of invalidBodies) {
    it(`rejects ${name} with INVALID_REQUEST`, async () => {
      const response = await api.explore(body);
      assert.equal(response.status, 400, response.text);
      assert.equal(response.body.error.code, "INVALID_REQUEST");
    });
  }

  const blockedTargets: Array<[string, (port: number) => string, string]> = [
    ["non-http scheme", () => "file:///etc/passwd", "INVALID_URL"],
    ["embedded credentials", (port) => `http://user:pass@allowed.test:${port}/app/`, "INVALID_URL"],
    ["domain outside the allowlist", (port) => `http://other.test:${port}/app/`, "DOMAIN_NOT_AUTHORISED"],
    ["allowlisted name resolving to a private address", (port) => `http://internal.allowed.test:${port}/`, "DESTINATION_BLOCKED"],
    ["literal metadata address", (port) => `http://169.254.169.254:${port}/`, "DESTINATION_BLOCKED"],
    ["disallowed port", () => "http://allowed.test:6379/", "INVALID_URL"]
  ];
  for (const [name, url, code] of blockedTargets) {
    it(`refuses ${name} (${code})`, async () => {
      const response = await api.explore({ url: url(app.port) });
      assert.ok(response.status >= 400 && response.status < 500, response.text);
      assert.equal(response.body.error.code, code, response.text);
    });
  }

  it("never contacted the synthetic app for refused targets", () => {
    assert.equal(app.requests.length, 0);
    assertClean(api);
  });
});

describe("Exploration API: access control", { timeout: 60_000 }, () => {
  it("requires a valid API key on both discovery endpoints when keys are configured", async () => {
    const api = await startTestApi(testEnvironment(1, { DISCOVERY_API_KEYS: KEY }), createTestResolver());
    try {
      const body = { url: "notaurl" };
      assert.equal((await api.explore(body)).body.error.code, "UNAUTHORISED");
      const wrong = await api.explore(body, { authorization: "Bearer wrong-key-0123456789abcdefghij" });
      assert.equal(wrong.status, 401);
      assert.equal((await api.discover(body)).status, 401, "Phase 1 endpoint is protected too");
      // A valid key passes authentication (then fails validation, so no browser is started).
      assert.equal((await api.explore({}, { authorization: `Bearer ${KEY}` })).body.error.code, "INVALID_REQUEST");
      assert.equal((await api.explore({}, { "x-api-key": KEY })).body.error.code, "INVALID_REQUEST");
    } finally {
      await api.close();
    }
  });

  it("rate limits exploration requests per client", async () => {
    const api = await startTestApi(testEnvironment(1, { DISCOVERY_EXPLORE_RATE_LIMIT_PER_MINUTE: "2" }), createTestResolver());
    try {
      assert.equal((await api.explore({})).status, 400);
      assert.equal((await api.explore({})).status, 400);
      const limited = await api.explore({});
      assert.equal(limited.status, 429, limited.text);
      assert.equal(limited.body.error.code, "RATE_LIMITED");
      assert.ok(Number(limited.headers.get("retry-after")) >= 1);
      assert.equal((await api.discover({})).status, 400, "single-page endpoint is not affected by the exploration limit");
    } finally {
      await api.close();
    }
  });

  it("disables exploration in production when no API keys are configured", async () => {
    const env = testEnvironment(1, { NODE_ENV: "production" });
    delete env.DISCOVERY_PRIVATE_NETWORK_EXCEPTIONS;
    const api = await startTestApi(env, createTestResolver());
    try {
      const response = await api.explore({ url: "https://allowed.test/" });
      assert.equal(response.status, 503, response.text);
      assert.equal(response.body.error.code, "ENDPOINT_DISABLED");
    } finally {
      await api.close();
    }
  });
});

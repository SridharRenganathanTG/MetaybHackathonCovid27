import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RateLimiter } from "../src/modules/discovery/discovery.access.js";
import { loadDiscoveryConfig } from "../src/modules/discovery/discovery.config.js";
import type { LocatorCandidate } from "../src/modules/discovery/discovery.types.js";
import { explorationRequestSchema, resolveBudget } from "../src/modules/discovery/exploration/exploration.schemas.js";
import { GraphBuilder } from "../src/modules/discovery/exploration/graph-builder.js";
import {
  chooseLocator,
  evaluateInteraction,
  evaluateNavigationTarget,
  type InteractionCandidate
} from "../src/modules/discovery/exploration/safety-policy.js";
import { normaliseVolatileText, urlKey, urlPattern } from "../src/modules/discovery/exploration/state-fingerprint.js";

const locator = (strategy: LocatorCandidate["strategy"], value: string, unique: boolean | null = true): LocatorCandidate => ({
  strategy,
  value,
  ...(strategy === "role" ? { role: "button" } : {}),
  playwright: `locator(${value})`,
  stability: "high",
  unique
});

function candidate(overrides: Partial<InteractionCandidate> = {}): InteractionCandidate {
  return {
    elementType: "button",
    tagName: "button",
    role: "button",
    accessibleName: "Filters",
    visible: true,
    disabled: false,
    formObservationId: null,
    expanded: false,
    selected: null,
    locatorCandidates: [locator("css", "#filters")],
    ...overrides
  };
}

describe("interaction safety policy", () => {
  it("allows collapsed disclosures and unselected tabs", () => {
    assert.deepEqual(evaluateInteraction(candidate()), { allowed: true, action: "expand", locator: locator("css", "#filters") });
    const tab = evaluateInteraction(candidate({ elementType: "tab", role: "tab", accessibleName: "History", expanded: null, selected: false }));
    assert.equal(tab.allowed && tab.action, "switch_tab");
    const summary = evaluateInteraction(candidate({ tagName: "summary", accessibleName: "More info", locatorCandidates: [locator("cssPath", "details > summary")] }));
    assert.equal(summary.allowed && summary.action, "expand");
  });

  it("blocks controls without a structural read-only signal", () => {
    assert.deepEqual(evaluateInteraction(candidate({ expanded: null, accessibleName: "Refresh" })), { allowed: false, reason: "unknown_action" });
    assert.deepEqual(evaluateInteraction(candidate({ expanded: true })), { allowed: false, reason: "already_expanded" });
    assert.deepEqual(
      evaluateInteraction(candidate({ elementType: "tab", role: "tab", selected: true, expanded: null })),
      { allowed: false, reason: "already_selected" }
    );
  });

  it("deny rules win over structural allow signals", () => {
    const cases: Array<[Partial<InteractionCandidate>, string]> = [
      [{ visible: false }, "not_visible"],
      [{ disabled: true }, "disabled"],
      [{ accessibleName: "Delete project" }, "risky_label"],
      [{ accessibleName: "Sign out" }, "risky_label"],
      [{ accessibleName: "Pay now" }, "risky_label"],
      [{ accessibleName: "Options", locatorCandidates: [locator("testId", "delete-menu-toggle")] }, "risky_label"],
      [{ accessibleName: "Options", locatorCandidates: [locator("css", "#remove_item")] }, "risky_label"],
      [{ formObservationId: "obs_form" }, "form_control"],
      // A tab inside a form may be a submit button: the form rule applies first.
      [{ elementType: "tab", role: "tab", selected: false, expanded: null, formObservationId: "obs_form" }, "form_control"]
    ];
    for (const [overrides, reason] of cases) {
      assert.deepEqual(evaluateInteraction(candidate(overrides)), { allowed: false, reason }, JSON.stringify(overrides));
    }
  });

  it("only clicks unique, non-text locators", () => {
    assert.deepEqual(
      evaluateInteraction(candidate({ locatorCandidates: [locator("text", "Filters"), locator("css", ".btn", false)] })),
      { allowed: false, reason: "no_stable_locator" }
    );
    assert.equal(chooseLocator([locator("role", "Filters"), locator("css", "#filters")])?.strategy, "css");
    assert.equal(chooseLocator([locator("role", "FAQ"), locator("cssPath", "details > summary")], "summary")?.strategy, "cssPath");
    assert.equal(chooseLocator([locator("css", "#x", null)]), null, "unknown uniqueness is not enough");
  });
});

describe("navigation target policy", () => {
  const check = (href: string, labels: string[] = [], download = false) => evaluateNavigationTarget(new URL(href), labels, download);

  it("allows ordinary read-only pages", () => {
    for (const href of ["https://a.test/reports", "https://a.test/products/42?sort=name", "https://a.test/app#/settings"]) {
      assert.deepEqual(check(href), { allowed: true }, href);
    }
  });

  it("skips GET targets that may change state", () => {
    for (const href of [
      "https://a.test/logout",
      "https://a.test/items/7/delete",
      "https://a.test/account/confirm-email",
      "https://a.test/cart/add?id=1",
      "https://a.test/list?action=archive",
      "https://a.test/oauth/callback",
      "https://a.test/app#/checkout"
    ]) {
      assert.deepEqual(check(href), { allowed: false, reason: "unsafe_target" }, href);
    }
    assert.deepEqual(check("https://a.test/go", ["Unsubscribe"]), { allowed: false, reason: "unsafe_target" });
  });

  it("skips downloads and URLs carrying redacted secrets", () => {
    assert.deepEqual(check("https://a.test/export", [], true), { allowed: false, reason: "download" });
    assert.deepEqual(check("https://a.test/files/report.zip"), { allowed: false, reason: "download" });
    assert.deepEqual(check("https://a.test/view?token=[REDACTED]"), { allowed: false, reason: "sensitive_parameters" });
  });
});

describe("state identity helpers", () => {
  it("normalises volatile tokens but keeps record numbers in titles", () => {
    const a = normaliseVolatileText("Updated 2026-01-02T10:00:00Z, 5 minutes ago — 1,234 items (id 3f2a9b7c1d)");
    const b = normaliseVolatileText("Updated 2026-03-04T11:30:00Z, just now — 99 items (id 9e8d7c6b5a)");
    assert.equal(a, b);
    assert.notEqual(normaliseVolatileText("Product 1", true), normaliseVolatileText("Product 2", true));
    assert.equal(normaliseVolatileText("Product 1"), normaliseVolatileText("Product 2"));
    assert.equal(normaliseVolatileText("Run at 10:45 pm", true), normaliseVolatileText("Run at 9:05 am", true));
  });

  it("derives URL keys without tracking parameters or fragments", () => {
    assert.equal(urlKey(new URL("https://a.test/about?utm_source=x&b=2&a=1#top")), urlKey(new URL("https://a.test/about?a=1&b=2")));
    assert.notEqual(urlKey(new URL("https://a.test/app#/profile")), urlKey(new URL("https://a.test/app#/dashboard")), "hash routes are distinct");
  });

  it("groups record URLs into patterns", () => {
    assert.equal(urlPattern(new URL("https://a.test/orders/17/lines?page=2")), urlPattern(new URL("https://a.test/orders/9381/lines?page=5")));
    assert.equal(
      urlPattern(new URL("https://a.test/u/3f2a9b7c-1d2e-4f50-8a9b-0c1d2e3f4a5b")),
      urlPattern(new URL("https://a.test/u/0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"))
    );
    assert.notEqual(urlPattern(new URL("https://a.test/orders")), urlPattern(new URL("https://a.test/invoices")));
  });
});

describe("graph builder", () => {
  it("rejects nodes and edges without evidence", () => {
    const graph = new GraphBuilder(10);
    assert.throws(() => graph.addNode("a", "application_state", "A", {}, []), /no evidence/);
    graph.addNode("a", "application_state", "A", {}, ["obs_1"]);
    graph.addNode("b", "application_state", "B", {}, ["obs_2"]);
    assert.throws(() => graph.addEdge("SWITCHES_TO", "a", "b", {}, []), /no evidence/);
  });

  it("merges duplicates, ignores dangling edges and caps element nodes", () => {
    const graph = new GraphBuilder(1);
    graph.addNode("s", "application_state", "S", {}, ["obs_1"]);
    graph.addNode("s", "application_state", "S", { extra: true }, ["obs_1", "obs_2"]);
    assert.equal(graph.addEdge("CONTAINS", "s", "missing", {}, ["obs_1"]), null);
    assert.equal(graph.addNode("e1", "interactive_element", "E1", {}, ["obs_3"]), true);
    assert.equal(graph.addNode("e2", "interactive_element", "E2", {}, ["obs_4"]), false);
    assert.equal(graph.truncated, true);
    graph.addEdge("OBSERVED_ON", "e1", "s", {}, ["obs_3"]);
    graph.addEdge("OBSERVED_ON", "e1", "s", {}, ["obs_5"]);
    const { nodes, edges } = graph.build();
    assert.deepEqual(nodes.find((n) => n.id === "s")?.evidence, ["obs_1", "obs_2"]);
    assert.equal(nodes.find((n) => n.id === "s")?.properties.extra, true);
    assert.equal(edges.length, 1);
    assert.deepEqual(edges[0]?.evidence, ["obs_3", "obs_5"]);
  });
});

describe("exploration budgets and configuration", () => {
  const config = loadDiscoveryConfig({ NODE_ENV: "test", DISCOVERY_ALLOWED_DOMAINS: "a.test" }).exploration;

  it("uses the documented defaults and server limits", () => {
    assert.deepEqual(config.defaults, { maxPages: 15, maxDepth: 3, timeoutMs: 90_000, maxInteractionsPerPage: 5, maxRetries: 1 });
    assert.deepEqual(config.limits, { maxPages: 30, maxDepth: 5, timeoutMs: 180_000, maxInteractionsPerPage: 10, maxRetries: 2 });
  });

  it("lets clients lower budgets but clamps them to the server limits", () => {
    assert.deepEqual(resolveBudget(undefined, config), { effective: config.defaults, clamped: [] });
    assert.deepEqual(resolveBudget({ maxPages: 5, maxDepth: 1 }, config).effective, { ...config.defaults, maxPages: 5, maxDepth: 1 });
    const clamped = resolveBudget({ maxPages: 9_999, timeoutMs: 3_600_000, maxRetries: 50 }, config);
    assert.equal(clamped.effective.maxPages, 30);
    assert.equal(clamped.effective.timeoutMs, 180_000);
    assert.equal(clamped.effective.maxRetries, 2);
    assert.deepEqual(clamped.clamped.sort(), ["maxPages", "maxRetries", "timeoutMs"]);
  });

  it("validates the request shape strictly", () => {
    assert.ok(explorationRequestSchema.safeParse({ url: "https://a.test", options: { maxPages: 3 } }).success);
    assert.ok(!explorationRequestSchema.safeParse({ url: "https://a.test", options: { maxPages: -1 } }).success);
    assert.ok(!explorationRequestSchema.safeParse({ url: "https://a.test", options: { headless: false } }).success);
    assert.ok(!explorationRequestSchema.safeParse({ url: "https://a.test", extra: 1 }).success);
  });

  it("rejects defaults above limits, short API keys and invalid values", () => {
    const base = { NODE_ENV: "test", DISCOVERY_ALLOWED_DOMAINS: "a.test" };
    assert.throws(() => loadDiscoveryConfig({ ...base, DISCOVERY_EXPLORE_DEFAULT_MAX_PAGES: "40" }));
    assert.throws(() => loadDiscoveryConfig({ ...base, DISCOVERY_API_KEYS: "short" }));
    assert.throws(() => loadDiscoveryConfig({ ...base, DISCOVERY_EXPLORE_MAX_DEPTH_LIMIT: "-1" }));
    const access = loadDiscoveryConfig({ ...base, DISCOVERY_API_KEYS: "a".repeat(24) + ", " + "b".repeat(30) }).access;
    assert.equal(access.apiKeys.length, 2);
  });
});

describe("rate limiter", () => {
  it("allows N requests per sliding minute per client", () => {
    const limiter = new RateLimiter(2);
    assert.equal(limiter.take("a", 0), null);
    assert.equal(limiter.take("a", 10_000), null);
    assert.equal(limiter.take("a", 20_000), 40, "retry after the oldest hit leaves the window");
    assert.equal(limiter.take("b", 20_000), null, "clients are independent");
    assert.equal(limiter.take("a", 60_001), null, "window slides");
  });

  it("bounds the number of tracked clients", () => {
    const limiter = new RateLimiter(1, 2);
    limiter.take("a", 0);
    limiter.take("b", 0);
    limiter.take("c", 0);
    assert.equal(limiter.take("a", 1), null, "evicted client starts fresh");
  });
});

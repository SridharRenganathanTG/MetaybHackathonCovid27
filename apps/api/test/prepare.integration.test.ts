import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { disqualifyingBlock } from "../src/modules/discovery/graph/product-graph.types.js";
import { fail, MockProvider } from "./helpers/mock-ai.js";
import { startSyntheticClinic, type SyntheticClinic } from "./helpers/synthetic-clinic.js";
import { createTestResolver, startTestApi, testEnvironment, type TestApi } from "./helpers/test-env.js";

/**
 * Phase 6 preparation: one server-owned call chains real Chromium exploration, analysis and graph building.
 * The AI provider is a deterministic MOCK; results say nothing about a real model.
 */

const KEY_A = "prepare-key-a-0123456789abcdef";
const KEY_B = "prepare-key-b-0123456789abcdef";
const A = { authorization: `Bearer ${KEY_A}` };
const B = { authorization: `Bearer ${KEY_B}` };

describe("Preparation API (mocked AI, real exploration)", { timeout: 300_000 }, () => {
  let clinic: SyntheticClinic;
  let api: TestApi;
  const provider = new MockProvider();

  before(async () => {
    clinic = await startSyntheticClinic();
    api = await startTestApi(
      testEnvironment(clinic.port, {
        DISCOVERY_API_KEYS: `${KEY_A},${KEY_B}`,
        DISCOVERY_EXPLORE_RATE_LIMIT_PER_MINUTE: "100",
        DISCOVERY_ANALYZE_RATE_LIMIT_PER_MINUTE: "100"
      }),
      createTestResolver(),
      { aiProvider: provider }
    );
  });

  after(async () => {
    await api?.close();
    await clinic?.close();
  });

  it("goes from a URL to a stored, owner-scoped capability graph in one call", async () => {
    const response = await api.post("/prepare", { url: `${clinic.origin}/dashboard`, options: { maxPages: 10, maxDepth: 2 }, displayName: "Clinic" }, A);
    assert.equal(response.status, 200, response.text);
    const data = response.body.data;
    for (const id of ["sessionId", "analysisId", "graphId"]) assert.match(data[id], /^[0-9a-f-]{36}$/, id);
    assert.equal(data.product.displayName, "Clinic");
    assert.equal(data.product.origin, clinic.origin);
    assert.ok(data.readiness.capabilities > 0);
    assert.equal(data.readiness.demoReady.length, Math.min(12, data.readiness.demoCandidates));
    assert.ok(data.exploration.states > 0);
    for (const key of ["exploreMs", "analyzeMs", "graphMs", "totalMs"]) assert.equal(typeof data.timings[key], "number", key);
    assert.ok(data.timings.totalMs >= data.timings.exploreMs);

    // The graph is the same one the graph API serves, and only to its owner.
    const graph = await api.get(`/graph/${data.graphId}`, A);
    assert.equal(graph.status, 200, graph.text);
    assert.equal(graph.body.data.analysisId, data.analysisId);
    assert.equal((await api.get(`/graph/${data.graphId}`, B)).status, 404);
  });

  it("streams stage progress as newline-delimited JSON, then the result", async () => {
    const response = await fetch(`${api.baseUrl}/api/v1/discovery/prepare?stream=1`, {
      method: "POST",
      headers: { "content-type": "application/json", ...A },
      body: JSON.stringify({ url: `${clinic.origin}/dashboard`, options: { maxPages: 4, maxDepth: 1 } })
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /application\/x-ndjson/);
    const events = (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
    const stages = events.filter((e) => e.type === "stage").map((e) => `${e.stage}:${e.status}`);
    assert.deepEqual(stages, ["explore:started", "explore:completed", "analyze:started", "analyze:completed", "graph:started", "graph:completed"]);
    const done = events.at(-1);
    assert.equal(done.type, "done");
    assert.match(done.data.graphId, /^[0-9a-f-]{36}$/);
  });

  it("reports the failing stage with the original error code, and never fabricates a graph", async () => {
    provider.reset(fail("unavailable")); // the analysis stage cannot reach the model
    try {
      const response = await api.post("/prepare", { url: `${clinic.origin}/dashboard`, options: { maxPages: 3, maxDepth: 1 } }, A);
      assert.ok(response.status >= 400, response.text);
      assert.equal(response.body.success, false);
      assert.equal(response.body.error.details.stage, "analyze");
      assert.match(response.body.sessionId, /^[0-9a-f-]{36}$/, "the explored session is identified");
      assert.equal(response.body.data, undefined);
    } finally {
      provider.reset();
    }
  });

  it("reuses exploration's URL policy, validation and authentication", async () => {
    assert.equal((await api.post("/prepare", { url: "http://169.254.169.254/latest/meta-data" }, A)).body.error.details.stage, "explore");
    assert.equal((await api.post("/prepare", { url: `${clinic.origin}/dashboard`, extra: true }, A)).status, 400);
    assert.equal((await api.post("/prepare", { url: `${clinic.origin}/dashboard` }, {})).status, 401);
  });
});

describe("Read-only readiness and unclassified controls", () => {
  it("lets an unclassified (fail-closed) control restrict, not disqualify, a read-only capability", () => {
    const unknown = { interaction: "blocked", policyReason: "unknown_action" };
    assert.equal(disqualifyingBlock(unknown, true), false);
    assert.equal(disqualifyingBlock(unknown, false), true, "mutating capabilities stay blocked");
    for (const reason of ["risky_label", "form_control"]) {
      assert.equal(disqualifyingBlock({ interaction: "blocked", policyReason: reason }, true), true, reason);
    }
    assert.equal(disqualifyingBlock({ interaction: "executed", policyReason: null }, true), false);
  });
});

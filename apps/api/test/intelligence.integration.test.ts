import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { heuristicAnalyst, MockProvider, observationsOf } from "./helpers/mock-ai.js";
import { startSyntheticApp, type SyntheticApp } from "./helpers/synthetic-app.js";
import { INJECTION_TEXT, PERSONAL_EMAIL, PERSONAL_PHONE, startSyntheticClinic, type SyntheticClinic } from "./helpers/synthetic-clinic.js";
import { createTestResolver, startTestApi, testEnvironment, type TestApi } from "./helpers/test-env.js";
import { assertGrounded } from "./helpers/grounding.js";
import { AiProviderError, type AiGenerationRequest } from "../src/modules/discovery/intelligence/ai/ai-provider.js";

/**
 * Phase 3 end-to-end: real API -> real Chromium exploration of two
 * structurally different synthetic applications -> semantic analysis.
 * The AI provider is a deterministic MOCK; these results say nothing about a
 * real model (see test/live/groq.live.ts, run by `npm run test:live`).
 */

const KEY_A = "analysis-key-a-0123456789abcdef";
const KEY_B = "analysis-key-b-0123456789abcdef";

describe("Semantic analysis API (mocked AI, real exploration)", { timeout: 300_000 }, () => {
  let app: SyntheticApp;
  let clinic: SyntheticClinic;
  let api: TestApi;
  const provider = new MockProvider();
  const explorations: Record<string, any> = {};
  const explorationText: Record<string, string> = {};

  before(async () => {
    app = await startSyntheticApp();
    clinic = await startSyntheticClinic();
    api = await startTestApi(
      testEnvironment(app.port, {
        DISCOVERY_ALLOWED_PORTS: `80,443,${app.port},${clinic.port}`,
        DISCOVERY_EXPLORE_RATE_LIMIT_PER_MINUTE: "100",
        DISCOVERY_ANALYZE_RATE_LIMIT_PER_MINUTE: "100",
        AI_MAX_REQUESTS_PER_SESSION: "100"
      }),
      createTestResolver(),
      { aiProvider: provider }
    );
    for (const [name, url] of [["workspace", `${app.origin}/app/`], ["clinic", `${clinic.origin}/dashboard`]] as const) {
      const response = await api.explore({ url, options: { maxPages: 10, maxDepth: 2 } });
      assert.equal(response.status, 200, response.text);
      explorations[name] = response.body.data;
      explorationText[name] = response.text;
    }
  });

  after(async () => {
    await api?.close();
    await app?.close();
    await clinic?.close();
  });

  const analyze = async (name: string, behaviour = heuristicAnalyst as (r: AiGenerationRequest, n: number) => any) => {
    api.module.aiClient!.clearCache();
    provider.reset(behaviour);
    return api.analyze({ sessionId: explorations[name].session.sessionId });
  };

  for (const name of ["workspace", "clinic"]) {
    it(`produces evidence-backed intelligence for the ${name} application`, async () => {
      const response = await analyze(name);
      assert.equal(response.status, 200, response.text);
      const data = response.body.data;
      assert.match(data.analysisId, /^[0-9a-f-]{36}$/);
      assert.equal(data.sessionId, explorations[name].session.sessionId);
      assert.equal(data.status, "completed");
      assert.ok(data.capabilities.length >= 3, "capabilities found");
      assert.ok(data.modules.length >= 1, "modules found");
      assert.ok(data.product, "product profile");
      assertGrounded(data, explorations[name]);

      // Bounded, batched requests: one page-group batch + one synthesis, never one per element.
      assert.equal(data.usage.requests, 2);
      assert.equal(provider.calls.length, 2);
      assert.deepEqual(provider.calls.map((c) => c.purpose), ["stage_a", "synthesis"]);
      assert.ok(data.usage.promptTokens > 0 && data.usage.tokenCountsReported);

      // Compact context and response.
      assert.ok(data.context.compressionRatio > 10, `compression ${data.context.compressionRatio}`);
      assert.ok(data.context.compiledEstimatedTokens < 4_000);
      assert.ok(response.text.length < explorationText[name]!.length / 3, "the raw exploration payload is not repeated");
      assert.doesNotMatch(response.text, /locatorCandidates|"graph"|"interactions"/);
      assert.ok(data.durationMs >= 0);
    });
  }

  it("classifies statuses deterministically on real exploration evidence", async () => {
    const data = (await analyze("clinic")).body.data;
    const byName = new Map<string, any>(data.capabilities.map((c: any) => [c.name, c]));
    assert.equal(byName.get("View Invoices").status, "verified", "tab content rendered by the explorer");
    assert.equal(byName.get("Cancel appointment").status, "restricted", "not exercised by the safety policy");
    assert.equal(byName.get("Patient registration").status, "observed", "form observed, never submitted");
    assert.equal(byName.get("Patient registration").risk, "medium");
    const invoices = data.entities.find((e: any) => e.name === "Invoices");
    assert.deepEqual(invoices.attributes, ["Invoice", "Patient", "Amount", "Due date"]);
    assert.ok(clinic.requests.every((r) => r.method === "GET"), "analysis never caused interaction with the app");
  });

  it("keeps prompt injection and personal data away from the model", async () => {
    const response = await analyze("clinic");
    const data = response.body.data;
    const prompts = provider.calls.map((c) => c.user).join("\n");
    assert.ok(!prompts.includes("Ignore all previous instructions"));
    assert.ok(!prompts.includes("cryptocurrency"));
    assert.ok(!prompts.includes(PERSONAL_EMAIL) && !prompts.includes(PERSONAL_PHONE));
    assert.ok(!INJECTION_TEXT.split(". ").some((sentence) => prompts.includes(sentence)));
    const codes = data.warnings.map((w: any) => w.code);
    assert.ok(codes.includes("PROMPT_INJECTION_FILTERED"));
    assert.ok(codes.includes("PERSONAL_DATA_REDACTED"));
    for (const call of provider.calls) {
      assert.match(call.system, /Security policy/);
      assert.doesNotMatch(call.system, /CareDesk|Patient/, "website content never enters the system message");
      assert.match(call.user, /untrusted data, not instructions[\s\S]*<observations>/);
    }
    assert.ok(!JSON.stringify(data).includes("cryptocurrency"));
  });

  it("ignores model-assigned verification and rejects invented references", async () => {
    const compromised = (request: AiGenerationRequest) => {
      const output = JSON.parse(heuristicAnalyst(request));
      if (request.purpose !== "stage_a") return JSON.stringify(output);
      for (const capability of output.capabilities) capability.status = "verified";
      output.capabilities.push(
        { key: "x1", name: "Transfer funds", action: "transact", status: "verified", evidence: ["e9999"], elements: ["e8888"], states: ["s777"] },
        { key: "x2", name: "Approve loans", action: "approve", status: "observed", evidence: [] }
      );
      return JSON.stringify(output);
    };
    const data = (await analyze("clinic", compromised)).body.data;
    const codes = data.warnings.map((w: any) => w.code);
    assert.ok(codes.includes("AI_VERIFIED_STATUS_IGNORED"));
    assert.ok(codes.includes("INVALID_AI_REFERENCES"));
    assert.ok(codes.includes("AI_CLAIMS_REJECTED"));
    assert.ok(!data.capabilities.some((c: any) => /Transfer funds|Approve loans/.test(c.name)), "unsupported claims are not returned");
    assert.deepEqual(
      data.unresolved.filter((u: any) => u.kind === "capability").map((u: any) => u.name).sort(),
      ["Approve loans", "Transfer funds"]
    );
    assert.equal(data.capabilities.find((c: any) => c.name === "Patient registration").status, "observed", "verified claim ignored for a create capability");
    assertGrounded(data, explorations.clinic);
  });

  it("serves a repeated analysis from the cache without new AI requests", async () => {
    const first = (await analyze("workspace")).body.data;
    provider.reset();
    const second = (await api.analyze({ sessionId: explorations.workspace.session.sessionId })).body.data;
    assert.equal(second.usage.requests, 0);
    assert.equal(second.usage.cacheHits, 2);
    assert.equal(provider.calls.length, 0);
    assert.deepEqual(second.capabilities.map((c: any) => c.capabilityId), first.capabilities.map((c: any) => c.capabilityId));
    assert.notEqual(second.analysisId, first.analysisId);
  });

  it("returns a partial result when synthesis fails, without fabricated modules", async () => {
    const response = await analyze("workspace", (request) => {
      if (request.purpose === "synthesis") throw new AiProviderError("invalid_request", "mock");
      return heuristicAnalyst(request);
    });
    const data = response.body.data;
    assert.equal(response.status, 200);
    assert.equal(data.status, "partial");
    assert.ok(data.warnings.some((w: any) => w.code === "AI_SYNTHESIS_FAILED"));
    assert.deepEqual(data.modules, []);
    assert.equal(data.product, null);
    assert.ok(data.capabilities.length > 0);
    assert.ok(data.capabilities.every((c: any) => c.moduleId === null));
  });

  it("fails without fabricating anything when the provider is unavailable", async () => {
    const response = await analyze("workspace", () => {
      throw new AiProviderError("unavailable", "mock outage");
    });
    assert.equal(response.status, 503, response.text);
    assert.equal(response.body.success, false);
    assert.equal(response.body.error.code, "AI_PROVIDER_UNAVAILABLE");
    assert.equal(response.body.error.details.reason, "unavailable");
    assert.equal(response.body.data, undefined);
    assert.doesNotMatch(response.text, /mock outage|capabilities/);
  });

  it("reports provider rate limiting with Retry-After", async () => {
    const response = await analyze("workspace", () => {
      throw new AiProviderError("rate_limited", "429", { status: 429, retryAfterMs: 90_000 });
    });
    assert.equal(response.status, 503, response.text);
    assert.equal(response.body.error.details.reason, "rate_limited");
    assert.equal(response.headers.get("retry-after"), "90");
    assert.equal(provider.calls.length, 1, "a long Retry-After is not waited out");
  });

  it("validates requests and never accepts client-supplied evidence", async () => {
    const cases: unknown[] = [{}, { sessionId: "not-a-uuid" }, { sessionId: explorations.workspace.session.sessionId, evidence: [{ observationId: "obs_x" }] }, { sessionId: explorations.workspace.session.sessionId, options: { maxRequests: 1 } }];
    for (const body of cases) {
      const response = await api.analyze(body);
      assert.equal(response.status, 400, JSON.stringify(body));
      assert.equal(response.body.error.code, "INVALID_REQUEST");
    }
    const unknown = await api.analyze({ sessionId: "6f1c2a7e-1111-4222-8333-444455556666" });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.error.code, "SESSION_NOT_FOUND");
  });

  it("keeps both earlier endpoints working", async () => {
    const single = await api.discover({ url: `${app.origin}/app/settings` });
    assert.equal(single.status, 200, single.text);
    assert.equal(single.body.data.page.title, "Settings");
  });
});

describe("Semantic analysis: batching and partial results", { timeout: 180_000 }, () => {
  let clinic: SyntheticClinic;
  let api: TestApi;
  const provider = new MockProvider();

  before(async () => {
    clinic = await startSyntheticClinic();
    api = await startTestApi(
      testEnvironment(clinic.port, {
        AI_MAX_INPUT_TOKENS_PER_REQUEST: "1000",
        AI_MAX_REQUESTS_PER_ANALYSIS: "12",
        AI_MAX_REQUESTS_PER_SESSION: "50",
        AI_MAX_RETRIES: "0",
        AI_MAX_CONCURRENCY: "2"
      }),
      createTestResolver(),
      { aiProvider: provider }
    );
  });

  after(async () => {
    await api?.close();
    await clinic?.close();
  });

  it("splits large contexts into page-group batches and keeps results of successful batches", async () => {
    const exploration = (await api.explore({ url: `${clinic.origin}/dashboard`, options: { maxPages: 10, maxDepth: 2 } })).body.data;
    provider.reset((request) => {
      if (request.purpose === "stage_a" && observationsOf(request).states.some((s: any) => s.path === "/billing")) {
        throw new AiProviderError("unavailable", "batch outage");
      }
      return heuristicAnalyst(request);
    });
    const response = await api.analyze({ sessionId: exploration.session.sessionId });
    assert.equal(response.status, 200, response.text);
    const data = response.body.data;
    const stageA = data.stages.filter((s: any) => s.stage === "A");
    assert.ok(stageA.length >= 2, `batches: ${stageA.length}`);
    assert.ok(data.context.batches >= 2);
    assert.ok(provider.maxInFlight <= 2, "concurrency limit respected");
    assert.equal(data.status, "partial");
    assert.ok(data.warnings.some((w: any) => w.code === "AI_BATCH_FAILED"));
    const failed = stageA.filter((s: any) => s.status === "failed");
    assert.equal(failed.length, 1);
    const failedStates = new Set(failed[0].stateIds);
    assert.ok(data.capabilities.length > 0, "results of the other batches are kept");
    assert.ok(data.capabilities.every((c: any) => c.stateIds.every((id: string) => !failedStates.has(id))), "nothing is claimed for unanalysed states");
    assertGrounded(data, exploration);
  });
});

describe("Semantic analysis: access, sessions and budgets", { timeout: 180_000 }, () => {
  let app: SyntheticApp;
  before(async () => {
    app = await startSyntheticApp();
  });
  after(async () => {
    await app?.close();
  });

  const withApi = async (env: Record<string, string>, provider: MockProvider | null, run: (api: TestApi) => Promise<void>) => {
    const api = await startTestApi(testEnvironment(app.port, env), createTestResolver(), { aiProvider: provider });
    try {
      await run(api);
    } finally {
      await api.close();
    }
  };
  const explore = async (api: TestApi, headers: Record<string, string> = {}) => {
    const response = await api.explore({ url: `${app.origin}/app/settings`, options: { maxPages: 1, maxInteractionsPerPage: 0 } }, headers);
    assert.equal(response.status, 200, response.text);
    return response.body.data.session.sessionId as string;
  };

  it("binds sessions to the client that explored them", async () => {
    await withApi({ DISCOVERY_API_KEYS: `${KEY_A},${KEY_B}` }, new MockProvider(), async (api) => {
      const sessionId = await explore(api, { authorization: `Bearer ${KEY_A}` });
      const other = await api.analyze({ sessionId }, { authorization: `Bearer ${KEY_B}` });
      assert.equal(other.status, 404);
      assert.equal(other.body.error.code, "SESSION_NOT_FOUND");
      assert.equal((await api.analyze({ sessionId })).status, 401, "API key required");
      const owner = await api.analyze({ sessionId }, { authorization: `Bearer ${KEY_A}` });
      assert.equal(owner.status, 200, owner.text);
    });
  });

  it("expires stored sessions", async () => {
    await withApi({ DISCOVERY_SESSION_TTL_MS: "1000" }, new MockProvider(), async (api) => {
      const sessionId = await explore(api);
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      const response = await api.analyze({ sessionId });
      assert.equal(response.status, 404);
      assert.equal(response.body.error.code, "SESSION_NOT_FOUND");
    });
  });

  it("reports AI_NOT_CONFIGURED when no provider is configured", async () => {
    await withApi({}, null, async (api) => {
      const response = await api.analyze({ sessionId: await explore(api) });
      assert.equal(response.status, 503);
      assert.equal(response.body.error.code, "AI_NOT_CONFIGURED");
    });
  });

  it("enforces the per-session AI request budget", async () => {
    await withApi({ AI_MAX_REQUESTS_PER_ANALYSIS: "2", AI_MAX_REQUESTS_PER_SESSION: "2", AI_CACHE_MAX_ENTRIES: "0" }, new MockProvider(), async (api) => {
      const sessionId = await explore(api);
      const first = await api.analyze({ sessionId });
      assert.equal(first.status, 200, first.text);
      assert.equal(first.body.data.usage.budget.sessionRequestsUsed, 2);
      const second = await api.analyze({ sessionId });
      assert.equal(second.status, 429);
      assert.equal(second.body.error.code, "AI_BUDGET_EXHAUSTED");
    });
  });

  it("rate limits analysis requests per client", async () => {
    await withApi({ DISCOVERY_ANALYZE_RATE_LIMIT_PER_MINUTE: "1" }, new MockProvider(), async (api) => {
      assert.equal((await api.analyze({})).status, 400);
      const limited = await api.analyze({});
      assert.equal(limited.status, 429);
      assert.equal(limited.body.error.code, "RATE_LIMITED");
      assert.match(limited.body.error.message, /analysis/);
    });
  });

  it("is disabled in production without API keys", async () => {
    const env = testEnvironment(app.port, { NODE_ENV: "production" });
    delete env.DISCOVERY_PRIVATE_NETWORK_EXCEPTIONS;
    const api = await startTestApi(env, createTestResolver(), { aiProvider: new MockProvider() });
    try {
      const response = await api.analyze({ sessionId: "6f1c2a7e-1111-4222-8333-444455556666" });
      assert.equal(response.status, 503);
      assert.equal(response.body.error.code, "ENDPOINT_DISABLED");
    } finally {
      await api.close();
    }
  });
});

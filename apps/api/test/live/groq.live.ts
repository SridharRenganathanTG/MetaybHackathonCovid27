import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { startSyntheticApp, type SyntheticApp } from "../helpers/synthetic-app.js";
import { INJECTION_TEXT, PERSONAL_EMAIL, PERSONAL_PHONE, startSyntheticClinic, type SyntheticClinic } from "../helpers/synthetic-clinic.js";
import { createTestResolver, startTestApi, testEnvironment, type TestApi } from "../helpers/test-env.js";
import { assertGrounded } from "../helpers/grounding.js";
import { GroqProvider } from "../../src/modules/discovery/intelligence/ai/groq-provider.js";
import type { AiGenerationRequest, AiGenerationResult, AiProvider } from "../../src/modules/discovery/intelligence/ai/ai-provider.js";
import { STAGE_A_SYSTEM, SYNTHESIS_SYSTEM } from "../../src/modules/discovery/intelligence/prompts.js";
import { loadIntelligenceConfig } from "../../src/modules/discovery/intelligence/intelligence.config.js";

/**
 * LIVE cloud test: real Chromium exploration of the two synthetic apps, then
 * real Groq requests. Not part of `npm test`; run with `npm run test:live`.
 * Skipped unless AI_PROVIDER=groq, GROQ_API_KEY and GROQ_MODEL are configured.
 * Only synthetic application content is sent. Prompts are kept in memory for
 * assertions and never written out. Set LIVE_OUTPUT_DIR to save the analysis
 * responses (no prompts, no keys).
 */

const config = loadIntelligenceConfig(process.env);
const skip = config.provider.kind === "groq" ? false : `Groq not configured: ${config.provider.reason}`;

class RecordingProvider implements AiProvider {
  readonly name: string;
  readonly requests: AiGenerationRequest[] = [];
  /** Per-call metadata only (no prompt or response text). */
  readonly outcomes: string[] = [];
  constructor(private readonly inner: GroqProvider) {
    this.name = inner.name;
  }
  get model(): string {
    return this.inner.model;
  }
  verifyModel(signal?: AbortSignal): Promise<void> {
    return this.inner.verifyModel(signal);
  }
  generateJson(request: AiGenerationRequest): Promise<AiGenerationResult> {
    this.requests.push(request);
    return this.inner.generateJson(request).then(
      (result) => {
        this.outcomes.push(`${request.purpose}: finish=${result.finishReason} completionTokens=${result.usage?.completionTokens ?? "?"}`);
        return result;
      },
      (error: unknown) => {
        // Error kind only: provider messages can carry account identifiers.
        this.outcomes.push(`${request.purpose}: error=${(error as { kind?: string }).kind ?? "unknown"}`);
        throw error;
      }
    );
  }
}

describe("LIVE Groq semantic analysis", { skip, timeout: 600_000 }, () => {
  let app: SyntheticApp;
  let clinic: SyntheticClinic;
  let api: TestApi;
  let provider: RecordingProvider;

  before(async () => {
    if (config.provider.kind !== "groq") return;
    provider = new RecordingProvider(new GroqProvider(config.provider));
    app = await startSyntheticApp();
    clinic = await startSyntheticClinic();
    api = await startTestApi(
      testEnvironment(app.port, { DISCOVERY_ALLOWED_PORTS: `80,443,${app.port},${clinic.port}` }),
      createTestResolver(),
      { aiProvider: provider }
    );
  });

  after(async () => {
    await api?.close();
    await app?.close();
    await clinic?.close();
  });

  it("produces validated, evidence-grounded output from a real model for two different apps", async () => {
    const targets = [
      ["workspace", `${app.origin}/app/`],
      ["clinic", `${clinic.origin}/dashboard`]
    ] as const;
    for (const [name, url] of targets) {
      const explored = await api.explore({ url, options: { maxPages: 10, maxDepth: 2 } });
      assert.equal(explored.status, 200, explored.text);
      const before = provider.requests.length;
      const analysed = await api.analyze({ sessionId: explored.body.data.session.sessionId });
      console.log(`[LIVE] ${name} calls: ${provider.outcomes.splice(0).join(" | ")}`);
      assert.equal(analysed.status, 200, analysed.text);
      const data = analysed.body.data;

      if (process.env.LIVE_OUTPUT_DIR) {
        mkdirSync(process.env.LIVE_OUTPUT_DIR, { recursive: true });
        writeFileSync(join(process.env.LIVE_OUTPUT_DIR, `${name}-groq-analysis.json`), JSON.stringify(analysed.body, null, 2));
      }
      console.log(
        `[LIVE groq ${data.usage.model}] ${name}: status=${data.status} requests=${data.usage.requests} ` +
          `tokens=${data.usage.totalTokens} modules=${data.modules.length} capabilities=${data.capabilities.length} ` +
          `entities=${data.entities.length} relationships=${data.relationships.length} ` +
          `warnings=${data.warnings.map((w: { code: string }) => w.code).join(",") || "none"}`
      );

      assert.ok(["completed", "partial"].includes(data.status));
      assert.ok(data.usage.requests >= 1 && data.usage.requests <= 6);
      assert.ok(data.capabilities.length > 0, "a real model should yield at least one validated capability");
      assertGrounded(data, explored.body.data);
      for (const capability of data.capabilities) {
        if (capability.status === "verified") assert.ok(["view", "navigate"].includes(capability.action));
        assert.ok(capability.evidenceIds.length > 0);
      }

      const sent = provider.requests.slice(before);
      assert.ok(sent.length >= 1);
      for (const request of sent) {
        assert.ok(!request.user.includes(INJECTION_TEXT.slice(0, 40)));
        assert.ok(!request.user.includes(PERSONAL_EMAIL));
        assert.ok(!request.user.includes(PERSONAL_PHONE));
        assert.ok([STAGE_A_SYSTEM, SYNTHESIS_SYSTEM].includes(request.system), "system prompts are fixed; observed data goes only in the user message");
      }
    }
  });

  it("plans a requirement-driven demonstration workflow from a real graph", async () => {
    const timings: Record<string, number> = {};
    const time = async <T>(label: string, run: () => Promise<T>): Promise<T> => {
      const started = performance.now();
      try {
        return await run();
      } finally {
        timings[label] = Math.round(performance.now() - started);
      }
    };
    const explored = await time("exploreMs", () => api.explore({ url: `${clinic.origin}/dashboard`, options: { maxPages: 10, maxDepth: 2 } }));
    assert.equal(explored.status, 200, explored.text);
    const sessionId = explored.body.data.session.sessionId;
    const analysed = await time("analyzeMs", () => api.analyze({ sessionId }));
    assert.equal(analysed.status, 200, analysed.text);
    const graph = await time("graphMs", () => api.graph({ sessionId, analysisId: analysed.body.data.analysisId, displayName: "CareDesk (live)" }));
    assert.equal(graph.status, 201, graph.text);
    const requirement = "Show me patient management and appointments. Can I cancel an appointment? Does it support automated invoice generation?";
    const planned = await time("workflowMs", () => api.post(`/graph/${graph.body.data.graphId}/workflows`, { requirement }));
    console.log(`[LIVE] workflow calls: ${provider.outcomes.splice(0).join(" | ")}`);
    assert.equal(planned.status, 201, planned.text);
    const workflow = planned.body.data;
    console.log(
      `[LIVE groq ${workflow.aiUsage.model}] workflow: status=${workflow.status} steps=${workflow.steps.length} ` +
        `executable=${workflow.steps.filter((s: { executable: boolean }) => s.executable).length} ` +
        `coverage=${JSON.stringify(workflow.coverage)} escalations=${workflow.humanAssistance.length} ` +
        `tokens=${workflow.aiUsage.totalTokens} timings=${JSON.stringify(timings)}`
    );
    if (process.env.LIVE_OUTPUT_DIR) {
      mkdirSync(process.env.LIVE_OUTPUT_DIR, { recursive: true });
      writeFileSync(join(process.env.LIVE_OUTPUT_DIR, "clinic-groq-workflow.json"), JSON.stringify({ timings, workflow }, null, 2));
    }

    assert.equal(workflow.validation.valid, true, workflow.validation.errors.join("\n"));
    const ready = new Set(graph.body.data.capabilities.filter((c: { demoCandidate: boolean }) => c.demoCandidate).map((c: { nodeId: string }) => c.nodeId));
    const known = new Set(graph.body.data.capabilities.map((c: { nodeId: string }) => c.nodeId));
    for (const step of workflow.steps) {
      if (step.capabilityNodeId) assert.ok(known.has(step.capabilityNodeId));
      if (step.executable) assert.ok(ready.has(step.capabilityNodeId));
      if (step.url) assert.equal(new URL(step.url).origin, graph.body.data.product.origin);
    }
    assert.ok(workflow.steps.some((s: { executable: boolean }) => s.executable), "patients/appointments are demonstrable");
    assert.ok(workflow.humanAssistance.length > 0, "cancellation and invoice generation need a human");
  });
});

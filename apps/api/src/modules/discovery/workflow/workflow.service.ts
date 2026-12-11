import { randomUUID } from "node:crypto";
import { DiscoveryError } from "../discovery.errors.js";
import type { GraphService } from "../graph/graph.service.js";
import { AnalysisBudget, UsageTracker, type AiClient } from "../intelligence/ai/ai-client.js";
import { AiProviderError } from "../intelligence/ai/ai-provider.js";
import { parseModelJson } from "../intelligence/semantic.schemas.js";
import { buildCatalogue, PLANNER_SYSTEM, plannerOutputSchema } from "./planner-prompt.js";
import type { WorkflowConfig } from "./workflow.config.js";
import { compileWorkflow } from "./workflow-compiler.js";
import type { DemonstrationWorkflow } from "./workflow.types.js";

/** Bounded, expiring, owner-scoped in-memory workflow store (does not survive restarts). */
export class InMemoryWorkflowRepository {
  private readonly workflows = new Map<string, { owner: string; workflow: DemonstrationWorkflow }>();

  constructor(
    private readonly options: { maxWorkflows: number; now?: () => number }
  ) {}

  put(owner: string, workflow: DemonstrationWorkflow): void {
    this.evictExpired();
    if (this.workflows.has(workflow.workflowId)) throw new Error("Workflow id collision");
    this.workflows.set(workflow.workflowId, { owner, workflow });
    while (this.workflows.size > this.options.maxWorkflows) {
      const oldest = this.workflows.keys().next().value;
      if (oldest === undefined) break;
      this.workflows.delete(oldest);
    }
  }

  get(workflowId: string, graphId: string, owner: string): DemonstrationWorkflow | null {
    const entry = this.workflows.get(workflowId);
    if (!entry) return null;
    if (Date.parse(entry.workflow.expiresAt) <= (this.options.now ?? Date.now)()) {
      this.workflows.delete(workflowId);
      return null;
    }
    return entry.owner === owner && entry.workflow.graphId === graphId ? entry.workflow : null;
  }

  get size(): number {
    this.evictExpired();
    return this.workflows.size;
  }

  clear(): void {
    this.workflows.clear();
  }

  private evictExpired(): void {
    const now = (this.options.now ?? Date.now)();
    for (const [id, entry] of this.workflows) if (Date.parse(entry.workflow.expiresAt) <= now) this.workflows.delete(id);
  }
}

/**
 * Requirement-driven demonstration planner (Phase 5). One AI request (plus
 * bounded retries) interprets the requirement against a compact capability
 * catalogue; everything else is deterministic. Nothing is executed.
 */
export class WorkflowService {
  /** AI requests spent per graph (all workflows together). */
  private readonly graphRequests = new Map<string, number>();

  constructor(
    private readonly deps: {
      config: WorkflowConfig;
      graphs: GraphService;
      repository: InMemoryWorkflowRepository;
      client: AiClient | null;
      unavailableReason: string | null;
      now?: () => Date;
    }
  ) {}

  async create(graphId: string, owner: string, requirement: string, signal?: AbortSignal): Promise<DemonstrationWorkflow> {
    const graph = this.deps.graphs.load(graphId, owner);
    const client = this.deps.client;
    if (!client) {
      throw new DiscoveryError("AI_NOT_CONFIGURED", { details: { reason: this.deps.unavailableReason ?? "No AI provider configured." } });
    }
    const { config } = this.deps;
    const used = this.graphRequests.get(graphId) ?? 0;
    const remaining = config.maxAiRequestsPerGraph - used;
    if (remaining <= 0) {
      throw new DiscoveryError("AI_BUDGET_EXHAUSTED", { message: "The AI request budget for workflows of this graph is exhausted.", details: { graphRequestLimit: config.maxAiRequestsPerGraph } });
    }

    const workflowId = randomUUID();
    const catalogue = buildCatalogue(graph, requirement);
    const budget = new AnalysisBudget(Math.min(config.maxAiRequestsPerWorkflow, remaining), 30_000, Date.now() + config.planningTimeoutMs);
    const usage = new UsageTracker(client.provider.name, client.provider.model);
    let plan;
    try {
      plan = await client.generate(
        {
          purpose: "workflow_plan",
          system: PLANNER_SYSTEM,
          user: catalogue.user,
          maxOutputTokens: config.maxOutputTokens,
          parse: (content) => parseModelJson(plannerOutputSchema, content)
        },
        { budget, usage, ...(signal ? { signal } : {}) }
      );
    } catch (error) {
      throw plannerFailure(error, workflowId, usage.report.requests);
    } finally {
      this.graphRequests.set(graphId, used + usage.report.requests);
    }

    const workflow = compileWorkflow({
      graph,
      workflowId,
      requirement,
      plan,
      refs: catalogue.refs,
      config,
      createdAt: (this.deps.now ?? (() => new Date()))(),
      usage: usage.report,
      cached: usage.report.cacheHits > 0 && usage.report.requests === 0
    });
    if (!workflow.validation.valid) {
      throw new DiscoveryError("WORKFLOW_INVALID", { details: { workflowId, errors: workflow.validation.errors.slice(0, 10) } });
    }
    this.deps.repository.put(owner, workflow);
    return workflow;
  }

  get(graphId: string, workflowId: string, owner: string): DemonstrationWorkflow {
    this.deps.graphs.load(graphId, owner);
    const workflow = this.deps.repository.get(workflowId, graphId, owner);
    if (!workflow) throw new DiscoveryError("WORKFLOW_NOT_FOUND");
    return workflow;
  }
}

function plannerFailure(error: unknown, workflowId: string, requests: number): DiscoveryError {
  if (error instanceof DiscoveryError) return error;
  const aiError = error instanceof AiProviderError ? error : null;
  const kind = aiError?.kind ?? "unavailable";
  const details = { workflowId, reason: kind, requests };
  if (kind === "budget_exhausted") return new DiscoveryError("AI_BUDGET_EXHAUSTED", { details, cause: error });
  const retryAfterSeconds = aiError?.retryAfterMs ? Math.max(1, Math.ceil(aiError.retryAfterMs / 1000)) : kind === "rate_limited" ? 30 : undefined;
  return new DiscoveryError("AI_PROVIDER_UNAVAILABLE", {
    message: "The AI provider could not interpret the requirement. No workflow was fabricated; retry later.",
    details,
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    cause: error
  });
}

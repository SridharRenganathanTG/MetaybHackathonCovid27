import { z } from "zod";

/** Demonstration workflow planner settings (Phase 5). Invalid values stop start-up. */
export interface WorkflowConfig {
  ttlMs: number;
  maxWorkflows: number;
  createRequestsPerMinute: number;
  /** AI requests (including retries) one workflow may use. */
  maxAiRequestsPerWorkflow: number;
  /** AI requests all workflows of one graph may use together. */
  maxAiRequestsPerGraph: number;
  maxOutputTokens: number;
  planningTimeoutMs: number;
  maxSteps: number;
  maxCapabilities: number;
  maxDurationMs: number;
  navigationTimeoutMs: number;
  interactionTimeoutMs: number;
  assertionTimeoutMs: number;
}

const integer = (fallback: number, min: number, max: number) =>
  z.preprocess(
    (value) => (value === undefined || value === "" ? undefined : Number(value)),
    z.number().int().min(min).max(max).default(fallback)
  );

const schema = z.object({
  WORKFLOW_TTL_MS: integer(86_400_000, 1_000, 7 * 86_400_000),
  WORKFLOW_STORE_MAX: integer(200, 1, 5_000),
  DISCOVERY_WORKFLOW_RATE_LIMIT_PER_MINUTE: integer(10, 1, 1_000),
  WORKFLOW_MAX_AI_REQUESTS: integer(3, 1, 10),
  WORKFLOW_MAX_AI_REQUESTS_PER_GRAPH: integer(30, 1, 1_000),
  WORKFLOW_MAX_OUTPUT_TOKENS: integer(1_500, 200, 8_000),
  WORKFLOW_PLANNING_TIMEOUT_MS: integer(60_000, 1_000, 300_000),
  WORKFLOW_MAX_STEPS: integer(40, 3, 200),
  WORKFLOW_MAX_CAPABILITIES: integer(8, 1, 50),
  WORKFLOW_MAX_DURATION_MS: integer(300_000, 10_000, 3_600_000),
  WORKFLOW_NAVIGATION_TIMEOUT_MS: integer(20_000, 1_000, 120_000),
  WORKFLOW_INTERACTION_TIMEOUT_MS: integer(5_000, 500, 60_000),
  WORKFLOW_ASSERTION_TIMEOUT_MS: integer(5_000, 500, 60_000)
});

export function loadWorkflowConfig(env: NodeJS.ProcessEnv = process.env): WorkflowConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error(
      `Invalid workflow configuration: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`
    );
  }
  const v = parsed.data;
  return {
    ttlMs: v.WORKFLOW_TTL_MS,
    maxWorkflows: v.WORKFLOW_STORE_MAX,
    createRequestsPerMinute: v.DISCOVERY_WORKFLOW_RATE_LIMIT_PER_MINUTE,
    maxAiRequestsPerWorkflow: v.WORKFLOW_MAX_AI_REQUESTS,
    maxAiRequestsPerGraph: v.WORKFLOW_MAX_AI_REQUESTS_PER_GRAPH,
    maxOutputTokens: v.WORKFLOW_MAX_OUTPUT_TOKENS,
    planningTimeoutMs: v.WORKFLOW_PLANNING_TIMEOUT_MS,
    maxSteps: v.WORKFLOW_MAX_STEPS,
    maxCapabilities: v.WORKFLOW_MAX_CAPABILITIES,
    maxDurationMs: v.WORKFLOW_MAX_DURATION_MS,
    navigationTimeoutMs: v.WORKFLOW_NAVIGATION_TIMEOUT_MS,
    interactionTimeoutMs: v.WORKFLOW_INTERACTION_TIMEOUT_MS,
    assertionTimeoutMs: v.WORKFLOW_ASSERTION_TIMEOUT_MS
  };
}

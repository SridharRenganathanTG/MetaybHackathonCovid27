import { z } from "zod";

/** Product Capability Graph settings (Phase 4). Invalid values stop start-up. */
export interface GraphConfig {
  /** Graphs outlive the discovery session that produced them. */
  ttlMs: number;
  maxGraphs: number;
  createRequestsPerMinute: number;
  readRequestsPerMinute: number;
  /** Longest navigation path (in steps) considered when resolving a capability. */
  maxPathSteps: number;
}

const integer = (fallback: number, min: number, max: number) =>
  z.preprocess(
    (value) => (value === undefined || value === "" ? undefined : Number(value)),
    z.number().int().min(min).max(max).default(fallback)
  );

const schema = z.object({
  PRODUCT_GRAPH_TTL_MS: integer(86_400_000, 1_000, 7 * 86_400_000),
  PRODUCT_GRAPH_STORE_MAX: integer(50, 1, 1_000),
  DISCOVERY_GRAPH_RATE_LIMIT_PER_MINUTE: integer(20, 1, 1_000),
  DISCOVERY_GRAPH_READ_RATE_LIMIT_PER_MINUTE: integer(240, 1, 10_000),
  PRODUCT_GRAPH_MAX_PATH_STEPS: integer(8, 1, 20)
});

export function loadGraphConfig(env: NodeJS.ProcessEnv = process.env): GraphConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error(
      `Invalid product graph configuration: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`
    );
  }
  const v = parsed.data;
  return {
    ttlMs: v.PRODUCT_GRAPH_TTL_MS,
    maxGraphs: v.PRODUCT_GRAPH_STORE_MAX,
    createRequestsPerMinute: v.DISCOVERY_GRAPH_RATE_LIMIT_PER_MINUTE,
    readRequestsPerMinute: v.DISCOVERY_GRAPH_READ_RATE_LIMIT_PER_MINUTE,
    maxPathSteps: v.PRODUCT_GRAPH_MAX_PATH_STEPS
  };
}

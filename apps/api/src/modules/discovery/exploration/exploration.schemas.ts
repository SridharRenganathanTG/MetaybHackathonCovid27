import { z } from "zod";
import type { ExplorationBudget, ExplorationConfig } from "../discovery.config.js";
import { MAX_URL_LENGTH } from "../security/network-policy.js";

/**
 * POST /api/v1/discovery/explore request body. Option values are validated for
 * type and sanity here, then clamped to the server-side limits, so a client
 * can lower its budget but never exceed what the operator configured.
 */
export const explorationRequestSchema = z
  .object({
    url: z
      .string({ error: "url must be a string" })
      .trim()
      .min(1, "url is required")
      .max(MAX_URL_LENGTH, `url must be at most ${MAX_URL_LENGTH} characters`),
    options: z
      .object({
        maxPages: z.number().int().min(1).max(10_000).optional(),
        maxDepth: z.number().int().min(0).max(1_000).optional(),
        timeoutMs: z.number().int().min(5_000).max(86_400_000).optional(),
        maxInteractionsPerPage: z.number().int().min(0).max(1_000).optional(),
        maxRetries: z.number().int().min(0).max(100).optional()
      })
      .strict()
      .optional()
  })
  .strict();

export type ExplorationRequest = z.infer<typeof explorationRequestSchema>;
export type ExplorationOptions = NonNullable<ExplorationRequest["options"]>;

export interface ResolvedBudget {
  effective: ExplorationBudget;
  /** Names of options that were lowered to the server limit. */
  clamped: string[];
}

export function resolveBudget(options: ExplorationOptions | undefined, config: ExplorationConfig): ResolvedBudget {
  const effective = { ...config.defaults };
  const clamped: string[] = [];
  for (const key of Object.keys(effective) as Array<keyof ExplorationBudget>) {
    const requested = options?.[key];
    if (requested === undefined) continue;
    if (requested > config.limits[key]) {
      effective[key] = config.limits[key];
      clamped.push(key);
    } else {
      effective[key] = requested;
    }
  }
  return { effective, clamped };
}

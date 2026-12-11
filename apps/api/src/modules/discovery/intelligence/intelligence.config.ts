import { z } from "zod";

/**
 * Configuration of the semantic intelligence engine (Phase 3).
 *
 * Numeric limits are validated strictly (an invalid value stops start-up).
 * A missing or incomplete AI provider configuration does not: semantic
 * analysis is then unavailable (the endpoint answers AI_NOT_CONFIGURED) while
 * discovery and exploration keep working. No model is assumed: GROQ_MODEL must
 * be set explicitly, and its availability is checked against the provider.
 */

export type AiProviderSettings =
  | { kind: "groq" | "nvidia"; apiKey: string; model: string; baseUrl: string }
  | { kind: "none"; reason: string };

export interface IntelligenceConfig {
  provider: AiProviderSettings;
  /** The other provider (Groq behind NVIDIA, or NVIDIA behind Groq) when its key is set; otherwise none. */
  fallbackProvider: AiProviderSettings;
  requestTimeoutMs: number;
  maxConcurrency: number;
  maxRetries: number;
  maxRequestsPerAnalysis: number;
  maxRequestsPerSession: number;
  maxInputTokensPerRequest: number;
  maxOutputTokensPerRequest: number;
  maxTotalTokensPerAnalysis: number;
  /** Token budget of the compiled semantic context (all batches together). */
  contextTokenBudget: number;
  analysisTimeoutMs: number;
  cacheTtlMs: number;
  cacheMaxEntries: number;
  sessionTtlMs: number;
  maxStoredSessions: number;
  analyzeRequestsPerMinute: number;
}

export class IntelligenceConfigError extends Error {
  constructor(message: string) {
    super(`Invalid intelligence configuration: ${message}`);
    this.name = "IntelligenceConfigError";
  }
}

const integer = (fallback: number, min: number, max: number) =>
  z.preprocess(
    (value) => (value === undefined || value === "" ? undefined : Number(value)),
    z.number().int().min(min).max(max).default(fallback)
  );

const schema = z.object({
  NODE_ENV: z.string().optional(),
  AI_PROVIDER: z.string().default(""),
  GROQ_API_KEY: z.string().default(""),
  GROQ_MODEL: z.string().default(""),
  GROQ_BASE_URL: z.string().default(""),
  NVIDIA_API_KEY: z.string().default(""),
  NVIDIA_MODEL: z.string().default(""),
  NVIDIA_BASE_URL: z.string().default(""),
  AI_REQUEST_TIMEOUT_MS: integer(30_000, 1_000, 120_000),
  AI_MAX_CONCURRENCY: integer(2, 1, 8),
  AI_MAX_RETRIES: integer(2, 0, 5),
  AI_MAX_REQUESTS_PER_ANALYSIS: integer(6, 2, 30),
  AI_MAX_REQUESTS_PER_SESSION: integer(18, 2, 200),
  AI_MAX_INPUT_TOKENS_PER_REQUEST: integer(4_500, 1_000, 100_000),
  AI_MAX_OUTPUT_TOKENS_PER_REQUEST: integer(2_000, 256, 16_000),
  AI_MAX_TOTAL_TOKENS_PER_ANALYSIS: integer(30_000, 2_000, 1_000_000),
  AI_CONTEXT_MAX_TOKENS: integer(12_000, 500, 500_000),
  AI_ANALYSIS_TIMEOUT_MS: integer(120_000, 5_000, 600_000),
  AI_CACHE_TTL_MS: integer(3_600_000, 0, 86_400_000),
  AI_CACHE_MAX_ENTRIES: integer(200, 0, 5_000),
  DISCOVERY_SESSION_TTL_MS: integer(1_800_000, 1_000, 86_400_000),
  DISCOVERY_SESSION_STORE_MAX: integer(20, 1, 500),
  DISCOVERY_ANALYZE_RATE_LIMIT_PER_MINUTE: integer(6, 1, 600)
});

const DEFAULT_GROQ_BASE_URL = "https://api.groq.com";
/** Model families that cannot produce structured text output. */
const NON_CHAT_MODEL = /whisper|tts|playai|orpheus|guard|distil-whisper|embed/i;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

function baseUrlOf(values: z.infer<typeof schema>): string {
  if (!values.GROQ_BASE_URL.trim()) return DEFAULT_GROQ_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(values.GROQ_BASE_URL.trim());
  } catch {
    throw new IntelligenceConfigError("GROQ_BASE_URL is not a valid URL");
  }
  const loopback = LOOPBACK_HOSTS.has(parsed.hostname);
  if (parsed.protocol !== "https:" && !(loopback && parsed.protocol === "http:" && values.NODE_ENV !== "production")) {
    throw new IntelligenceConfigError("GROQ_BASE_URL must use https (plain http is allowed only for loopback outside production)");
  }
  if (parsed.username || parsed.password) throw new IntelligenceConfigError("GROQ_BASE_URL must not contain credentials");
  return parsed.origin;
}

function providerSettings(values: z.infer<typeof schema>): AiProviderSettings {
  // An invalid endpoint is a configuration error even while the provider is incomplete.
  const baseUrl = baseUrlOf(values);
  const provider = values.AI_PROVIDER.trim().toLowerCase();
  if (!provider) return { kind: "none", reason: "AI_PROVIDER is not set." };
  if (provider === "nvidia") return nvidiaSettings(values);
  if (provider !== "groq") {
    return { kind: "none", reason: `AI_PROVIDER "${provider}" is not supported in this phase (supported: groq, nvidia).` };
  }
  return groqSettings(values, baseUrl);
}

function nvidiaSettings(values: z.infer<typeof schema>): AiProviderSettings {
  // OpenAI-compatible endpoint; the base URL keeps its /v1 path.
  const nvKey = values.NVIDIA_API_KEY.trim();
  const nvModel = values.NVIDIA_MODEL.trim() || "nvidia/nemotron-3.5-bolt-e4b";
  if (!nvKey) return { kind: "none", reason: "NVIDIA_API_KEY is not set." };
  const nvBase = values.NVIDIA_BASE_URL.trim() || "https://integrate.api.nvidia.com/v1";
  if (!nvBase.startsWith("https://")) throw new IntelligenceConfigError("NVIDIA_BASE_URL must use https");
  return { kind: "nvidia", apiKey: nvKey, model: nvModel, baseUrl: nvBase.replace(/\/+$/, "") };
}

function groqSettings(values: z.infer<typeof schema>, baseUrl: string): AiProviderSettings {
  const apiKey = values.GROQ_API_KEY.trim();
  const model = values.GROQ_MODEL.trim();
  if (!apiKey) return { kind: "none", reason: "GROQ_API_KEY is not set." };
  if (!model) return { kind: "none", reason: "GROQ_MODEL is not set: configure a supported Groq chat model explicitly." };
  if (!/^[A-Za-z0-9._:/-]{1,120}$/.test(model) || NON_CHAT_MODEL.test(model)) {
    return { kind: "none", reason: "GROQ_MODEL does not name a supported chat-completion model." };
  }
  return { kind: "groq", apiKey, model, baseUrl };
}

export function loadIntelligenceConfig(env: NodeJS.ProcessEnv = process.env): IntelligenceConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new IntelligenceConfigError(parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
  }
  const values = parsed.data;
  if (values.AI_MAX_REQUESTS_PER_SESSION < values.AI_MAX_REQUESTS_PER_ANALYSIS) {
    throw new IntelligenceConfigError("AI_MAX_REQUESTS_PER_SESSION must be at least AI_MAX_REQUESTS_PER_ANALYSIS");
  }
  const provider = providerSettings(values);
  return {
    provider,
    fallbackProvider:
      provider.kind === "nvidia" ? groqSettings(values, baseUrlOf(values))
      : provider.kind === "groq" ? nvidiaSettings(values)
      : { kind: "none", reason: "No fallback provider." },
    requestTimeoutMs: values.AI_REQUEST_TIMEOUT_MS,
    maxConcurrency: values.AI_MAX_CONCURRENCY,
    maxRetries: values.AI_MAX_RETRIES,
    maxRequestsPerAnalysis: values.AI_MAX_REQUESTS_PER_ANALYSIS,
    maxRequestsPerSession: values.AI_MAX_REQUESTS_PER_SESSION,
    maxInputTokensPerRequest: values.AI_MAX_INPUT_TOKENS_PER_REQUEST,
    maxOutputTokensPerRequest: values.AI_MAX_OUTPUT_TOKENS_PER_REQUEST,
    maxTotalTokensPerAnalysis: values.AI_MAX_TOTAL_TOKENS_PER_ANALYSIS,
    contextTokenBudget: values.AI_CONTEXT_MAX_TOKENS,
    analysisTimeoutMs: values.AI_ANALYSIS_TIMEOUT_MS,
    cacheTtlMs: values.AI_CACHE_TTL_MS,
    cacheMaxEntries: values.AI_CACHE_MAX_ENTRIES,
    sessionTtlMs: values.DISCOVERY_SESSION_TTL_MS,
    maxStoredSessions: values.DISCOVERY_SESSION_STORE_MAX,
    analyzeRequestsPerMinute: values.DISCOVERY_ANALYZE_RATE_LIMIT_PER_MINUTE
  };
}

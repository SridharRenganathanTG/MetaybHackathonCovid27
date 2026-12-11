/**
 * Provider-independent AI interface. A provider performs exactly one
 * structured (JSON) generation call and classifies its failures; timeouts,
 * retries, back-off, concurrency, budgets and caching live in AiClient so
 * that every provider gets the same protection.
 */

export type AiErrorKind =
  | "timeout"
  | "rate_limited"
  | "unavailable"
  | "authentication"
  | "invalid_request"
  | "invalid_response"
  | "model_unavailable"
  | "budget_exhausted"
  | "cancelled";

const RETRIABLE: ReadonlySet<AiErrorKind> = new Set(["timeout", "rate_limited", "unavailable", "invalid_response"]);

export class AiProviderError extends Error {
  readonly kind: AiErrorKind;
  readonly status: number | null;
  /** Delay requested by the provider (Retry-After), when available. */
  readonly retryAfterMs: number | null;

  constructor(kind: AiErrorKind, message: string, options: { status?: number | null; retryAfterMs?: number | null; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "AiProviderError";
    this.kind = kind;
    this.status = options.status ?? null;
    this.retryAfterMs = options.retryAfterMs ?? null;
  }

  get retriable(): boolean {
    return RETRIABLE.has(this.kind);
  }
}

export interface AiGenerationRequest {
  /** Pipeline stage label; used for usage reporting only (never sent upstream). */
  purpose: string;
  /** Trusted instructions. */
  system: string;
  /** Untrusted data wrapped by the caller; never contains secrets. */
  user: string;
  maxOutputTokens: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface AiUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface AiGenerationResult {
  content: string;
  usage: AiUsage | null;
  model: string;
  finishReason: string | null;
}

export interface AiProvider {
  readonly name: string;
  readonly model: string;
  /** One JSON-mode generation call. Throws AiProviderError. */
  generateJson(request: AiGenerationRequest): Promise<AiGenerationResult>;
  /** Confirms the configured model is currently offered by the provider. Throws AiProviderError. */
  verifyModel?(signal?: AbortSignal): Promise<void>;
}

/**
 * Tries the primary provider, then the fallback when the primary fails (rate limit, outage, timeout, bad or
 * truncated output). AiClient still owns retries, so each retry tries the primary first again.
 */
export class FallbackProvider implements AiProvider {
  constructor(private readonly primary: AiProvider, private readonly fallback: AiProvider) {}

  get name(): string {
    return this.primary.name;
  }

  get model(): string {
    return this.primary.model;
  }

  async generateJson(request: AiGenerationRequest): Promise<AiGenerationResult> {
    try {
      const result = await this.primary.generateJson(request);
      if (result.finishReason !== "length") return result;
    } catch (error) {
      if (request.signal?.aborted || (error instanceof AiProviderError && error.kind === "cancelled")) throw error;
    }
    return this.fallback.generateJson(request);
  }

  async verifyModel(signal?: AbortSignal): Promise<void> {
    try {
      await this.primary.verifyModel?.(signal);
    } catch (error) {
      if (!this.fallback.verifyModel) throw error;
      await this.fallback.verifyModel(signal);
    }
  }
}

/** Parses an HTTP Retry-After value (seconds or HTTP date) into milliseconds. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) return Math.round(Number(trimmed) * 1000);
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

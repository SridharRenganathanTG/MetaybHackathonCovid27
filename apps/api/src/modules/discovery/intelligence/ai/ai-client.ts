import { createHash } from "node:crypto";
import { CapacityError, Semaphore } from "../../browser/semaphore.js";
import { AiProviderError, type AiProvider, type AiUsage } from "./ai-provider.js";

/**
 * Resilience layer shared by every AI provider:
 *  - per-request timeouts bounded by the analysis deadline
 *  - bounded retries with exponential back-off and jitter
 *  - HTTP 429 handling honouring Retry-After (refusing waits that are too long)
 *  - a process-wide concurrency limit
 *  - request and token budgets (each upstream attempt, including retries, counts)
 *  - an in-memory TTL/LRU cache keyed by a fingerprint of the exact request
 * Responses are parsed and validated by the caller-supplied parser; a
 * response that fails parsing is treated as a retriable invalid response.
 * Nothing here logs prompts, responses or credentials.
 */

export interface AiClientOptions {
  timeoutMs: number;
  maxRetries: number;
  maxConcurrency: number;
  cacheTtlMs: number;
  cacheMaxEntries: number;
  backoffBaseMs?: number;
  maxBackoffMs?: number;
  /** Longest provider-requested wait that will be honoured before giving up. */
  maxRetryAfterMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
}

export interface UsageReport {
  provider: string;
  model: string;
  requests: number;
  succeeded: number;
  failed: number;
  retries: number;
  cacheHits: number;
  rateLimited: number;
  timeouts: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Estimated prompt tokens of the requests that were sent (or served from cache). */
  estimatedPromptTokens: number;
  /** True when token counts come from the provider; false when only estimates exist. */
  tokenCountsReported: boolean;
}

/** Budget for one analysis. Every upstream attempt is charged before it is sent. */
export class AnalysisBudget {
  requests = 0;
  tokens = 0;

  constructor(
    readonly maxRequests: number,
    readonly maxTotalTokens: number,
    readonly deadline: number,
    private readonly now: () => number = Date.now
  ) {}

  remainingMs(): number {
    return this.deadline - this.now();
  }

  charge(estimatedTokens: number): void {
    if (this.requests >= this.maxRequests) {
      throw new AiProviderError("budget_exhausted", "The AI request budget for this analysis is exhausted.");
    }
    if (this.tokens + estimatedTokens > this.maxTotalTokens) {
      throw new AiProviderError("budget_exhausted", "The AI token budget for this analysis is exhausted.");
    }
    if (this.remainingMs() < 1_000) {
      throw new AiProviderError("budget_exhausted", "The analysis time budget is exhausted.");
    }
    this.requests += 1;
  }

  recordTokens(tokens: number): void {
    this.tokens += tokens;
  }
}

export class UsageTracker {
  readonly report: UsageReport;

  constructor(provider: string, model: string) {
    this.report = {
      provider,
      model,
      requests: 0,
      succeeded: 0,
      failed: 0,
      retries: 0,
      cacheHits: 0,
      rateLimited: 0,
      timeouts: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      estimatedPromptTokens: 0,
      tokenCountsReported: false
    };
  }

  addUsage(usage: AiUsage | null): void {
    if (!usage) return;
    this.report.promptTokens += usage.promptTokens;
    this.report.completionTokens += usage.completionTokens;
    this.report.totalTokens += usage.totalTokens;
    this.report.tokenCountsReported = true;
  }
}

export interface AiCall<T> {
  purpose: string;
  system: string;
  user: string;
  maxOutputTokens: number;
  /** Parses and validates the raw content; throw to reject it. */
  parse: (content: string) => T;
}

export interface AiCallContext {
  budget: AnalysisBudget;
  usage: UsageTracker;
  signal?: AbortSignal;
}

/** ~3.5 characters per token: a conservative estimate for JSON-heavy English text. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new AiProviderError("cancelled", "The AI request was cancelled."));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AiProviderError("cancelled", "The AI request was cancelled."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

export class AiClient {
  private readonly semaphore: Semaphore;
  private readonly cache = new Map<string, { content: string; expiresAt: number }>();
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly now: () => number;

  constructor(
    readonly provider: AiProvider,
    private readonly options: AiClientOptions
  ) {
    this.semaphore = new Semaphore(options.maxConcurrency, 50);
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? Date.now;
  }

  get cacheSize(): number {
    return this.cache.size;
  }

  clearCache(): void {
    this.cache.clear();
  }

  async generate<T>(call: AiCall<T>, context: AiCallContext): Promise<T> {
    const { budget, usage, signal } = context;
    const key = this.cacheKey(call);
    const estimated = estimateTokens(call.system) + estimateTokens(call.user);

    const cached = this.readCache(key);
    if (cached !== null) {
      try {
        const parsed = call.parse(cached);
        usage.report.cacheHits += 1;
        usage.report.estimatedPromptTokens += estimated;
        return parsed;
      } catch {
        this.cache.delete(key);
      }
    }

    let lastError: AiProviderError | null = null;
    for (let attempt = 0; attempt <= this.options.maxRetries; attempt += 1) {
      if (signal?.aborted) throw new AiProviderError("cancelled", "The AI request was cancelled.");
      if (attempt > 0) {
        usage.report.retries += 1;
        await this.backoff(attempt, lastError, budget, signal);
      }
      budget.charge(estimated + call.maxOutputTokens);
      usage.report.requests += 1;
      usage.report.estimatedPromptTokens += estimated;
      try {
        const result = await this.callProvider(call, budget, signal);
        // Tokens are spent whether or not the response turns out to be usable.
        usage.addUsage(result.usage);
        budget.recordTokens(result.usage?.totalTokens ?? estimated + estimateTokens(result.content));
        if (result.finishReason === "length") {
          throw new AiProviderError("invalid_response", "The model output was truncated.");
        }
        const parsed = call.parse(result.content);
        usage.report.succeeded += 1;
        this.writeCache(key, result.content);
        return parsed;
      } catch (error) {
        usage.report.failed += 1;
        lastError = toProviderError(error);
        if (lastError.kind === "rate_limited") usage.report.rateLimited += 1;
        if (lastError.kind === "timeout") usage.report.timeouts += 1;
        if (!lastError.retriable) throw lastError;
      }
    }
    throw lastError ?? new AiProviderError("unavailable", "The AI request failed.");
  }

  private async callProvider(call: AiCall<unknown>, budget: AnalysisBudget, signal?: AbortSignal) {
    const timeoutMs = Math.max(1_000, Math.min(this.options.timeoutMs, budget.remainingMs()));
    let release: () => void;
    try {
      release = await this.semaphore.acquire(timeoutMs);
    } catch (error) {
      if (error instanceof CapacityError) throw new AiProviderError("rate_limited", "Too many concurrent AI requests.");
      throw error;
    }
    // The client enforces the timeout itself, so a provider that ignores it cannot hang an analysis.
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new AiProviderError("timeout", "The AI provider did not respond in time."));
      }, timeoutMs + 250);
    });
    try {
      return await Promise.race([
        this.provider.generateJson({
          purpose: call.purpose,
          system: call.system,
          user: call.user,
          maxOutputTokens: call.maxOutputTokens,
          timeoutMs,
          signal: controller.signal
        }),
        timeout
      ]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      release();
    }
  }

  private async backoff(attempt: number, previous: AiProviderError | null, budget: AnalysisBudget, signal?: AbortSignal): Promise<void> {
    const base = this.options.backoffBaseMs ?? 500;
    const cap = this.options.maxBackoffMs ?? 8_000;
    let delay = Math.min(cap, base * 2 ** (attempt - 1)) * (0.75 + Math.random() * 0.5);
    if (previous?.retryAfterMs !== null && previous?.retryAfterMs !== undefined) {
      if (previous.retryAfterMs > (this.options.maxRetryAfterMs ?? 20_000)) {
        throw new AiProviderError("rate_limited", "The AI provider asked to wait longer than allowed; try again later.", {
          retryAfterMs: previous.retryAfterMs
        });
      }
      delay = Math.max(delay, previous.retryAfterMs);
    }
    if (delay >= budget.remainingMs() - 1_000) {
      throw new AiProviderError("budget_exhausted", "Not enough analysis time left to retry the AI request.");
    }
    await this.sleep(Math.round(delay), signal);
  }

  private cacheKey(call: AiCall<unknown>): string {
    return createHash("sha256")
      .update(JSON.stringify([this.provider.name, this.provider.model, call.purpose, call.maxOutputTokens, call.system, call.user]))
      .digest("hex");
  }

  private readCache(key: string): string | null {
    if (this.options.cacheTtlMs <= 0 || this.options.cacheMaxEntries <= 0) return null;
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.cache.delete(key);
      return null;
    }
    this.cache.delete(key);
    this.cache.set(key, entry); // LRU refresh
    return entry.content;
  }

  private writeCache(key: string, content: string): void {
    if (this.options.cacheTtlMs <= 0 || this.options.cacheMaxEntries <= 0) return;
    this.cache.set(key, { content, expiresAt: this.now() + this.options.cacheTtlMs });
    while (this.cache.size > this.options.cacheMaxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}

function toProviderError(error: unknown): AiProviderError {
  if (error instanceof AiProviderError) return error;
  // Parser rejections (JSON syntax or schema violations) are invalid responses.
  return new AiProviderError("invalid_response", "The AI response did not match the required structure.", { cause: error });
}

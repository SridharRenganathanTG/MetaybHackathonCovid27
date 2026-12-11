import {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
  Groq
} from "groq-sdk";
import OpenAI from "openai";
import {
  AiProviderError,
  parseRetryAfter,
  type AiGenerationRequest,
  type AiGenerationResult,
  type AiProvider
} from "./ai-provider.js";

/**
 * Groq provider (OpenAI-compatible chat completions in JSON mode) built on
 * the installed groq-sdk. The SDK's own retries are disabled: AiClient owns
 * retry, back-off and Retry-After handling. Credentials are passed only to
 * the SDK; neither keys nor prompts are ever logged.
 */
export class GroqProvider implements AiProvider {
  readonly name = "groq";
  private readonly client: Groq;
  private modelVerifiedAt = 0;

  constructor(private readonly settings: { kind?: "groq" | "nvidia"; apiKey: string; model: string; baseUrl: string }) {
    const options = { apiKey: settings.apiKey, baseURL: settings.baseUrl, maxRetries: 0, timeout: 120_000 };
    // shortcut: NVIDIA goes through the openai SDK (same request/response shape), typed as Groq; give it its own class if the APIs drift.
    this.client = settings.kind === "nvidia" ? (new OpenAI(options) as unknown as Groq) : new Groq(options);
  }

  get model(): string {
    return this.settings.model;
  }

  async verifyModel(signal?: AbortSignal): Promise<void> {
    if (Date.now() - this.modelVerifiedAt < 10 * 60_000) return;
    try {
      const list = await this.client.models.list({ timeout: 15_000, maxRetries: 0, ...(signal ? { signal } : {}) });
      const entry = list.data.find((model) => model.id === this.settings.model) as { id: string; active?: boolean } | undefined;
      if (!entry || entry.active === false) {
        throw new AiProviderError("model_unavailable", "The configured model is not currently offered by the AI provider.");
      }
      this.modelVerifiedAt = Date.now();
    } catch (error) {
      throw classify(error);
    }
  }

  async generateJson(request: AiGenerationRequest): Promise<AiGenerationResult> {
    try {
      const completion = await this.client.chat.completions.create(
        {
          model: this.settings.model,
          messages: [
            { role: "system", content: request.system },
            { role: "user", content: request.user }
          ],
          temperature: 0,
          max_completion_tokens: request.maxOutputTokens,
          response_format: { type: "json_object" },
          ...reasoningOptions(this.settings.model)
        },
        { timeout: request.timeoutMs, maxRetries: 0, ...(request.signal ? { signal: request.signal } : {}) }
      );
      const choice = completion.choices[0];
      const content = choice?.message?.content;
      if (typeof content !== "string" || content.length === 0) {
        throw new AiProviderError("invalid_response", "The provider returned no content.");
      }
      const usage = completion.usage
        ? {
            promptTokens: completion.usage.prompt_tokens ?? 0,
            completionTokens: completion.usage.completion_tokens ?? 0,
            totalTokens: completion.usage.total_tokens ?? 0
          }
        : null;
      return { content, usage, model: completion.model ?? this.settings.model, finishReason: choice?.finish_reason ?? null };
    } catch (error) {
      throw classify(error);
    }
  }
}

/**
 * Reasoning models spend completion tokens on hidden reasoning; at the default
 * effort a large batch can exhaust max_completion_tokens before any JSON is
 * written (Groq then answers 400 json_validate_failed). Extraction needs little
 * reasoning, so ask for the lowest effort each model family accepts. Other
 * models reject the parameter, so it is only sent to known reasoning families.
 */
export function reasoningOptions(model: string): { reasoning_effort?: "low" | "none" } {
  if (/^openai\/gpt-oss/i.test(model)) return { reasoning_effort: "low" };
  if (/^qwen\/qwen3/i.test(model)) return { reasoning_effort: "none" };
  return {};
}

function classify(error: unknown): AiProviderError {
  if (error instanceof AiProviderError) return error;
  if (error instanceof APIConnectionTimeoutError || error instanceof OpenAI.APIConnectionTimeoutError) return new AiProviderError("timeout", "The AI provider did not respond in time.", { cause: error });
  if (error instanceof APIUserAbortError || error instanceof OpenAI.APIUserAbortError) return new AiProviderError("cancelled", "The AI request was cancelled.", { cause: error });
  if (error instanceof APIConnectionError || error instanceof OpenAI.APIConnectionError) return new AiProviderError("unavailable", "The AI provider could not be reached.", { cause: error });
  if (error instanceof APIError || error instanceof OpenAI.APIError) {
    const status = typeof error.status === "number" ? error.status : null;
    const headers = error.headers;
    const retryAfterMs =
      parseRetryAfter(headers?.get("retry-after-ms") ? String(Number(headers.get("retry-after-ms")) / 1000) : null) ??
      parseRetryAfter(headers?.get("retry-after"));
    // The SDK keeps the whole response body on `error.error` ({ error: { code, message } }).
    const body = error.error as { code?: unknown; error?: { code?: unknown } } | undefined;
    const code = body?.error?.code ?? body?.code ?? (error as { code?: unknown }).code;
    if (status === 429) return new AiProviderError("rate_limited", "The AI provider rate limit was reached.", { status, retryAfterMs, cause: error });
    if (status === 401 || status === 403) return new AiProviderError("authentication", "The AI provider rejected the credentials.", { status, cause: error });
    if (status === 404) return new AiProviderError("model_unavailable", "The configured model was not found.", { status, cause: error });
    if (status === 400 && code === "json_validate_failed") {
      return new AiProviderError("invalid_response", "The model did not produce valid JSON.", { status, cause: error });
    }
    if (status === 400 || status === 413 || status === 422) {
      return new AiProviderError("invalid_request", "The AI provider rejected the request.", { status, cause: error });
    }
    if (status !== null && status >= 500) return new AiProviderError("unavailable", "The AI provider is temporarily unavailable.", { status, retryAfterMs, cause: error });
    return new AiProviderError("unavailable", "The AI provider request failed.", { status, cause: error });
  }
  return new AiProviderError("unavailable", "The AI provider request failed.", { cause: error });
}

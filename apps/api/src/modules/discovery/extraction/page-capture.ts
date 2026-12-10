import type { Page } from "playwright";
import type { ExtractionLimits, ReadinessOptions } from "../discovery.config.js";
import { DiscoveryError } from "../discovery.errors.js";
import { rawExtractionSchema, type RawExtraction } from "../discovery.schemas.js";
import { DOM_STABILITY_SCRIPT, EXTRACTION_SCRIPT } from "./browser-scripts.js";
import { evaluateInIsolatedWorld, InPageScriptError } from "./isolated-evaluator.js";

/**
 * Waits (bounded) for client-side rendering to settle: load event, network
 * idle, then a quiet period without DOM mutations. Each step is best-effort;
 * a page that never settles is still extracted and flagged as unstable.
 */
export async function waitForPageReadiness(page: Page, options: ReadinessOptions): Promise<{ stable: boolean }> {
  await page.waitForLoadState("load", { timeout: options.loadTimeoutMs }).catch(() => undefined);
  await page.waitForLoadState("networkidle", { timeout: options.networkIdleTimeoutMs }).catch(() => undefined);
  try {
    const result = (await evaluateInIsolatedWorld(
      page,
      DOM_STABILITY_SCRIPT,
      { quietMs: options.quietMs, maxMs: options.maxStabilityWaitMs },
      options.maxStabilityWaitMs + 1_000
    )) as { stable?: unknown } | null;
    return { stable: result?.stable === true };
  } catch {
    return { stable: false };
  }
}

/** Runs the read-only extraction script and validates its untrusted output. */
export async function captureRawExtraction(page: Page, limits: ExtractionLimits): Promise<RawExtraction> {
  const { evaluationTimeoutMs, ...scriptLimits } = limits;
  let value: unknown;
  for (let attempt = 0; ; attempt += 1) {
    try {
      value = await evaluateInIsolatedWorld(page, EXTRACTION_SCRIPT, scriptLimits, evaluationTimeoutMs);
      break;
    } catch (error) {
      // A same-origin client-side redirect can replace the document mid-extraction: retry once.
      if (error instanceof InPageScriptError && error.contextLost && attempt === 0) {
        await page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => undefined);
        continue;
      }
      if (error instanceof InPageScriptError && /timed out/i.test(error.message)) {
        throw new DiscoveryError("DISCOVERY_TIMEOUT", {
          message: "The page did not respond to extraction within the time limit.",
          cause: error
        });
      }
      throw new DiscoveryError("BROWSER_FAILURE", { message: "Page extraction failed.", cause: error });
    }
  }

  const parsed = rawExtractionSchema.safeParse(value);
  if (!parsed.success) {
    throw new DiscoveryError("INTERNAL_ERROR", {
      message: "Page extraction produced an unexpected structure.",
      cause: parsed.error
    });
  }
  return parsed.data;
}

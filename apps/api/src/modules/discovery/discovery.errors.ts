/**
 * Discovery error model.
 *
 * Every failure that leaves the discovery module is converted into a
 * DiscoveryError with a stable, documented code. Messages are written for API
 * consumers and must never contain stack traces, credentials or raw upstream
 * error text.
 */

export const DISCOVERY_ERROR_CODES = {
  INVALID_REQUEST: { httpStatus: 400, message: "The request body is invalid." },
  INVALID_JSON: { httpStatus: 400, message: "The request body is not valid JSON." },
  INVALID_URL: { httpStatus: 400, message: "The URL is not valid for discovery." },
  UNAUTHORISED: { httpStatus: 401, message: "A valid API key is required." },
  RATE_LIMITED: { httpStatus: 429, message: "Too many exploration requests. Retry later." },
  ENDPOINT_DISABLED: {
    httpStatus: 503,
    message: "Multi-page exploration is disabled until API keys are configured (DISCOVERY_API_KEYS)."
  },
  DOMAIN_NOT_AUTHORISED: {
    httpStatus: 403,
    message: "The domain is not authorised for discovery."
  },
  DESTINATION_BLOCKED: {
    httpStatus: 403,
    message: "The destination resolves to a blocked network address."
  },
  REDIRECT_NOT_AUTHORISED: {
    httpStatus: 403,
    message: "The site redirected to a destination that is not authorised for discovery."
  },
  TARGET_UNREACHABLE: { httpStatus: 502, message: "The website could not be reached." },
  TARGET_HTTP_ERROR: {
    httpStatus: 502,
    message: "The website responded with an error status."
  },
  NAVIGATION_TIMEOUT: {
    httpStatus: 504,
    message: "The website did not finish loading within the navigation timeout."
  },
  DISCOVERY_TIMEOUT: {
    httpStatus: 504,
    message: "Discovery did not complete within the session time limit."
  },
  AUTHENTICATION_REQUIRED: {
    httpStatus: 422,
    message: "The page requires authentication and exposed no discoverable content."
  },
  SIGN_IN_FAILED: {
    httpStatus: 422,
    message: "Could not sign in with the demo account: no login form was found, or the product did not accept the sign-in."
  },
  ACCESS_RESTRICTED: {
    httpStatus: 422,
    message: "The website restricted automated access (for example a CAPTCHA or bot challenge)."
  },
  EMPTY_PAGE: { httpStatus: 422, message: "The page rendered no discoverable content." },
  BROWSER_FAILURE: { httpStatus: 503, message: "The discovery browser failed." },
  RESOURCE_EXHAUSTED: {
    httpStatus: 503,
    message: "Discovery capacity is exhausted. Retry later."
  },
  SESSION_NOT_FOUND: {
    httpStatus: 404,
    message: "The discovery session was not found or has expired. Run the exploration again."
  },
  AI_NOT_CONFIGURED: {
    httpStatus: 503,
    message: "Semantic analysis is not configured on this server."
  },
  AI_PROVIDER_UNAVAILABLE: {
    httpStatus: 503,
    message: "The AI provider could not produce an analysis. No results were fabricated; retry later."
  },
  AI_BUDGET_EXHAUSTED: {
    httpStatus: 429,
    message: "The AI request budget for this discovery session is exhausted."
  },
  ANALYSIS_NOT_FOUND: {
    httpStatus: 404,
    message: "The analysis was not found for this discovery session. Run the analysis again."
  },
  GRAPH_NOT_FOUND: { httpStatus: 404, message: "The product graph was not found or has expired." },
  CAPABILITY_NOT_FOUND: { httpStatus: 404, message: "The capability was not found in this product graph." },
  GRAPH_INTEGRITY_FAILED: {
    httpStatus: 500,
    message: "The product graph failed its integrity checks and was not stored."
  },
  WORKFLOW_NOT_FOUND: { httpStatus: 404, message: "The demonstration workflow was not found or has expired." },
  WORKFLOW_INVALID: {
    httpStatus: 500,
    message: "The demonstration workflow failed its integrity checks and was not stored."
  },
  INTERNAL_ERROR: { httpStatus: 500, message: "An unexpected error occurred." }
} as const;

export type DiscoveryErrorCode = keyof typeof DISCOVERY_ERROR_CODES;

export type DiscoveryErrorDetails = Record<string, string | number | boolean | null | string[]>;

export class DiscoveryError extends Error {
  public readonly code: DiscoveryErrorCode;
  public readonly httpStatus: number;
  public readonly details: DiscoveryErrorDetails | undefined;
  public readonly retryAfterSeconds: number | undefined;
  public sessionId: string | undefined;
  public durationMs: number | undefined;

  constructor(
    code: DiscoveryErrorCode,
    options: {
      message?: string;
      details?: DiscoveryErrorDetails;
      retryAfterSeconds?: number;
      cause?: unknown;
    } = {}
  ) {
    super(options.message ?? DISCOVERY_ERROR_CODES[code].message, { cause: options.cause });
    this.name = "DiscoveryError";
    this.code = code;
    this.httpStatus = DISCOVERY_ERROR_CODES[code].httpStatus;
    this.details = options.details;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export function isDiscoveryError(error: unknown): error is DiscoveryError {
  return error instanceof DiscoveryError;
}

export interface ErrorResponseBody {
  success: false;
  error: {
    code: DiscoveryErrorCode;
    message: string;
    details?: DiscoveryErrorDetails;
  };
  sessionId?: string;
  durationMs?: number;
}

export function toErrorResponseBody(error: DiscoveryError): ErrorResponseBody {
  const body: ErrorResponseBody = {
    success: false,
    error: { code: error.code, message: error.message }
  };
  if (error.details && Object.keys(error.details).length > 0) body.error.details = error.details;
  if (error.sessionId) body.sessionId = error.sessionId;
  if (error.durationMs !== undefined) body.durationMs = error.durationMs;
  return body;
}

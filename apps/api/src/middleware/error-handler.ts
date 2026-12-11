import type { ErrorRequestHandler } from "express";
import {
  DiscoveryError,
  isDiscoveryError,
  toErrorResponseBody
} from "../modules/discovery/discovery.errors.js";

interface BodyParserError {
  type?: string;
  status?: number;
}

function isBodyParserError(error: unknown): error is BodyParserError {
  return typeof error === "object" && error !== null && typeof (error as BodyParserError).type === "string";
}

/**
 * Final JSON error handler. Produces the consistent error envelope and never
 * exposes stack traces, internal messages or credentials to clients.
 */
export const apiErrorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  let error: DiscoveryError;
  if (isDiscoveryError(err)) {
    error = err;
  } else if (isBodyParserError(err) && err.type === "entity.parse.failed") {
    error = new DiscoveryError("INVALID_JSON");
  } else if (isBodyParserError(err) && err.type === "entity.too.large") {
    error = new DiscoveryError("INVALID_REQUEST", { message: "The request body is too large." });
  } else if (isBodyParserError(err) && typeof err.status === "number" && err.status >= 400 && err.status < 500) {
    error = new DiscoveryError("INVALID_REQUEST");
  } else {
    error = new DiscoveryError("INTERNAL_ERROR", { cause: err });
  }

  if (error.code === "INTERNAL_ERROR" || error.code === "BROWSER_FAILURE") {
    // Server-side diagnostics only; the response body stays generic.
    const cause = error.cause instanceof Error ? `${error.cause.name}: ${error.cause.message.split("\n")[0]}` : "";
    console.error(`[api] ${error.code}${error.sessionId ? ` session=${error.sessionId}` : ""} ${cause}`.trim());
  }

  if (error.retryAfterSeconds !== undefined) res.set("Retry-After", String(error.retryAfterSeconds));
  res.status(error.httpStatus).json(toErrorResponseBody(error));
};

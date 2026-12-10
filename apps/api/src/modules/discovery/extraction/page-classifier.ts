import { DiscoveryError } from "../discovery.errors.js";
import type { RawExtraction } from "../discovery.schemas.js";
import type { DiscoveryWarning } from "../discovery.types.js";

/**
 * Decides whether an observed page is usable, and flags authentication walls,
 * CAPTCHA / bot challenges, HTTP errors and empty pages. Discovery never
 * attempts to solve, bypass or log in through any of these.
 */

const CHALLENGE_TITLE =
  /^(?:just a moment|attention required|access denied|verify you are human|are you a robot|security check|please verify|checking your browser)/i;

const LOGIN_PATH = /(?:^|[/_-])(?:log-?in|sign-?in|auth|sso|session|account\/login|users\/sign_in)(?:$|[/_.?-])/i;

export interface PageAssessment {
  warnings: DiscoveryWarning[];
  partial: boolean;
}

export interface PageAssessmentInput {
  raw: RawExtraction;
  httpStatus: number | null;
  finalUrl: URL;
  visibleInteractiveCount: number;
  visiblePasswordFields: number;
  internalTargetCount: number;
}

/** Throws a DiscoveryError for unusable pages; returns warnings otherwise. */
export function assessPage(input: PageAssessmentInput): PageAssessment {
  const { raw, httpStatus } = input;
  const warnings: DiscoveryWarning[] = [];
  let partial = false;

  if (raw.challengeMarkers.length > 0 || CHALLENGE_TITLE.test(raw.title)) {
    throw new DiscoveryError("ACCESS_RESTRICTED", {
      details: { signals: raw.challengeMarkers.length > 0 ? raw.challengeMarkers : ["challenge-title"] }
    });
  }
  if (httpStatus === 403 || httpStatus === 429) {
    throw new DiscoveryError("ACCESS_RESTRICTED", {
      message: "The website refused automated access.",
      details: { httpStatus }
    });
  }

  const hasContent = raw.visibleTextLength > 0 || input.visibleInteractiveCount > 0;

  if (httpStatus === 401 || httpStatus === 407) {
    if (!hasContent) throw new DiscoveryError("AUTHENTICATION_REQUIRED", { details: { httpStatus } });
    partial = true;
    warnings.push({
      code: "AUTHENTICATION_REQUIRED",
      message: "The server requires authentication; only the publicly rendered page was observed.",
      details: { httpStatus }
    });
  } else if (httpStatus !== null && (httpStatus === 404 || httpStatus === 410 || httpStatus >= 500)) {
    throw new DiscoveryError("TARGET_HTTP_ERROR", { details: { httpStatus } });
  } else if (httpStatus !== null && httpStatus >= 400) {
    partial = true;
    warnings.push({
      code: "NON_SUCCESS_STATUS",
      message: "The page responded with a client error status; observations may be incomplete.",
      details: { httpStatus }
    });
  }

  if (!hasContent) throw new DiscoveryError("EMPTY_PAGE");

  if (input.visiblePasswordFields > 0 && !warnings.some((w) => w.code === "AUTHENTICATION_REQUIRED")) {
    const looksLikeLoginWall = LOGIN_PATH.test(input.finalUrl.pathname) || input.internalTargetCount <= 10;
    if (looksLikeLoginWall) partial = true;
    warnings.push({
      code: "AUTHENTICATION_REQUIRED",
      message: looksLikeLoginWall
        ? "The page appears to be a sign-in wall. Content behind authentication was not explored and no credentials were submitted."
        : "The page contains a credential form. No credentials were submitted.",
      details: { passwordFields: input.visiblePasswordFields }
    });
  }

  return { warnings, partial };
}

import { createHash, timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler } from "express";
import type { AccessConfig } from "./discovery.config.js";
import { DiscoveryError } from "./discovery.errors.js";

/**
 * Access control for the discovery endpoints.
 *
 *  - API keys: when DISCOVERY_API_KEYS is set, every discovery endpoint
 *    requires `Authorization: Bearer <key>` or `X-API-Key: <key>`. Keys are
 *    compared as SHA-256 digests in constant time.
 *  - Exploration gate: in production, multi-page exploration is disabled
 *    unless API keys are configured; it is also rate limited per client.
 *
 * This is a minimal, dependency-free control suitable for a single API
 * instance. Multi-instance deployments need a shared rate-limit store and
 * should place the API behind an authenticating gateway.
 */

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function presentedKey(req: Request): string | null {
  const header = req.get("authorization");
  if (header && /^Bearer\s+/i.test(header)) return header.replace(/^Bearer\s+/i, "").trim();
  const apiKey = req.get("x-api-key");
  return apiKey ? apiKey.trim() : null;
}

export function createApiKeyGuard(access: AccessConfig): RequestHandler {
  const accepted = access.apiKeys.map(digest);
  return (req, _res, next) => {
    if (accepted.length === 0) return next();
    const key = presentedKey(req);
    const candidate = digest(key ?? "");
    // Compare against every key so timing does not reveal which one matched.
    let matched = false;
    for (const expected of accepted) matched = timingSafeEqual(candidate, expected) || matched;
    if (!key || !matched) throw new DiscoveryError("UNAUTHORISED");
    next();
  };
}

/** Sliding one-minute window per client (API key digest, else remote address). */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly perMinute: number, private readonly maxClients = 10_000) {}

  /** Returns seconds to wait when the limit is exceeded, otherwise null (and records the hit). */
  take(client: string, now = Date.now()): number | null {
    const windowStart = now - 60_000;
    const recent = (this.hits.get(client) ?? []).filter((t) => t > windowStart);
    if (recent.length >= this.perMinute) {
      this.hits.set(client, recent);
      return Math.max(1, Math.ceil((recent[0]! - windowStart) / 1000));
    }
    recent.push(now);
    this.hits.delete(client);
    this.hits.set(client, recent);
    if (this.hits.size > this.maxClients) {
      const oldest = this.hits.keys().next().value;
      if (oldest !== undefined) this.hits.delete(oldest);
    }
    return null;
  }
}

/** Stable client identity: API-key digest when a key is presented, else the remote address. */
export function clientIdentity(req: Request): string {
  const key = presentedKey(req);
  return key ? `key:${digest(key).toString("hex").slice(0, 16)}` : `ip:${req.ip ?? "unknown"}`;
}

/**
 * Per-client rate limit for an expensive endpoint. In production the endpoint
 * is disabled unless API keys are configured.
 */
export function createRateLimitGate(access: AccessConfig, perMinute: number, message: string): RequestHandler {
  const limiter = new RateLimiter(perMinute);
  return (req, _res, next) => {
    if (access.production && access.apiKeys.length === 0) {
      throw new DiscoveryError("ENDPOINT_DISABLED", {
        message: "This endpoint is disabled until API keys are configured (DISCOVERY_API_KEYS)."
      });
    }
    const retryAfter = limiter.take(clientIdentity(req));
    if (retryAfter !== null) throw new DiscoveryError("RATE_LIMITED", { message, retryAfterSeconds: retryAfter });
    next();
  };
}

export function createExplorationGate(access: AccessConfig): RequestHandler {
  const limiter = new RateLimiter(access.exploreRequestsPerMinute);
  return (req, _res, next) => {
    if (access.production && access.apiKeys.length === 0) throw new DiscoveryError("ENDPOINT_DISABLED");
    const retryAfter = limiter.take(clientIdentity(req));
    if (retryAfter !== null) throw new DiscoveryError("RATE_LIMITED", { retryAfterSeconds: retryAfter });
    next();
  };
}

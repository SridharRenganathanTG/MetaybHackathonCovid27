import { isIP } from "node:net";
import { DiscoveryError } from "../discovery.errors.js";
import {
  classifyIpAddress,
  NO_PRIVATE_NETWORK_EXCEPTIONS,
  stripIpDecorations,
  type PrivateNetworkExceptions
} from "./ip-policy.js";

/**
 * Network policy shared by the API pre-check, the browser request guard and
 * the egress proxy, so that all three layers make identical decisions.
 */

export interface DomainRule {
  /** Lower-case hostname or IP literal, without trailing dot. */
  readonly host: string;
  /** "*.example.com" matches sub-domains of example.com, never example.com itself. */
  readonly includeSubdomains: boolean;
}

export interface NetworkPolicy {
  readonly allowedDomains: readonly DomainRule[];
  readonly allowedPorts: ReadonlySet<number>;
  readonly privateNetworkExceptions: PrivateNetworkExceptions;
  /**
   * When false (the default) the egress proxy refuses any request whose host
   * is not authorised: subresources, redirect hops and scripted navigations
   * included. When true, third-party public hosts may serve subresources.
   */
  readonly allowThirdPartySubresources: boolean;
  /**
   * Hosts authorised for one session only (session-authorisation.ts), never by configuration. They are
   * always checked strictly: a reserved name is refused even when private-network exceptions are
   * configured, and DNS answers must be public addresses (the exceptions never apply to them).
   */
  readonly sessionHosts?: ReadonlySet<string>;
}

/** Private-network exceptions that apply to a host: none for a session-authorised host. */
export function exceptionsFor(hostname: string, policy: NetworkPolicy): PrivateNetworkExceptions {
  const host = normaliseHostname(hostname);
  const configured = policy.allowedDomains.some((rule) => (rule.includeSubdomains ? host.endsWith(`.${rule.host}`) : host === rule.host));
  return policy.sessionHosts?.has(host) && !configured ? NO_PRIVATE_NETWORK_EXCEPTIONS : policy.privateNetworkExceptions;
}

export const MAX_URL_LENGTH = 2048;

const HOSTNAME_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/** Hostnames that must never be contacted, whatever DNS says. */
const RESERVED_NAME_SUFFIXES = [
  "localhost",
  "local",
  "internal",
  "intranet",
  "lan",
  "home.arpa",
  "localdomain"
];

export function normaliseHostname(hostname: string): string {
  return stripIpDecorations(hostname).toLowerCase().replace(/\.$/, "");
}

function isValidDnsName(host: string): boolean {
  if (host.length === 0 || host.length > 253) return false;
  return host.split(".").every((label) => HOSTNAME_LABEL.test(label));
}

export function parseDomainRule(raw: string): DomainRule {
  const entry = raw.trim().toLowerCase();
  const includeSubdomains = entry.startsWith("*.");
  const host = normaliseHostname(includeSubdomains ? entry.slice(2) : entry);
  if (!host) {
    throw new Error(`Invalid authorised domain "${raw}": use a hostname such as example.com or *.example.com`);
  }
  if (isIP(host) !== 0) {
    if (includeSubdomains) throw new Error(`Invalid authorised domain "${raw}": wildcards cannot apply to IP addresses`);
    return { host, includeSubdomains: false };
  }
  if (!isValidDnsName(host)) throw new Error(`Invalid authorised domain "${raw}"`);
  if (includeSubdomains && !host.includes(".")) {
    throw new Error(`Invalid authorised domain "${raw}": wildcard must be below a registrable domain`);
  }
  return { host, includeSubdomains };
}

export function isHostAuthorised(hostname: string, rules: readonly DomainRule[]): boolean {
  const host = normaliseHostname(hostname);
  return rules.some((rule) =>
    rule.includeSubdomains ? host.endsWith(`.${rule.host}`) : host === rule.host
  );
}

export function effectivePort(url: URL): number {
  if (url.port) return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

export function isReservedHostname(hostname: string): boolean {
  const host = normaliseHostname(hostname);
  if (isIP(host) !== 0) return false;
  if (!host.includes(".")) return true; // single-label names resolve via local search domains
  return RESERVED_NAME_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

export type RequestBlockReason =
  | "invalid_url"
  | "unsupported_protocol"
  | "embedded_credentials"
  | "port_not_allowed"
  | "reserved_hostname"
  | "blocked_ip"
  | "domain_not_authorised";

export interface RequestDecision {
  allowed: boolean;
  reason?: RequestBlockReason;
}

/**
 * Synchronous checks that need no DNS lookup. DNS-dependent checks happen in
 * the egress proxy and in {@link resolveAllowedAddresses}.
 */
export function evaluateRequestTarget(
  url: URL,
  policy: NetworkPolicy,
  options: { requireAuthorisedDomain: boolean }
): RequestDecision {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { allowed: false, reason: "unsupported_protocol" };
  }
  if (url.username || url.password) return { allowed: false, reason: "embedded_credentials" };
  if (!url.hostname) return { allowed: false, reason: "invalid_url" };
  if (!policy.allowedPorts.has(effectivePort(url))) return { allowed: false, reason: "port_not_allowed" };

  const host = normaliseHostname(url.hostname);
  const exceptions = exceptionsFor(host, policy);
  if (isIP(host) !== 0) {
    if (!classifyIpAddress(host, exceptions).allowed) {
      return { allowed: false, reason: "blocked_ip" };
    }
  } else if (isReservedHostname(host) && exceptions.size === 0) {
    return { allowed: false, reason: "reserved_hostname" };
  }

  if (options.requireAuthorisedDomain && !isHostAuthorised(host, policy.allowedDomains)) {
    return { allowed: false, reason: "domain_not_authorised" };
  }
  return { allowed: true };
}

/**
 * Validate a user-supplied discovery URL. Throws a DiscoveryError describing
 * the first violated rule. Returns the parsed, canonical URL.
 */
export function validateDiscoveryUrl(rawUrl: string, policy: NetworkPolicy): URL {
  const input = rawUrl.trim();
  if (input.length === 0 || input.length > MAX_URL_LENGTH) {
    throw new DiscoveryError("INVALID_URL", {
      message: `The URL must be between 1 and ${MAX_URL_LENGTH} characters.`
    });
  }
  // Reject ASCII control characters and whitespace outright rather than relying on parser repair.
  if (/[\u0000- \u007f]/.test(input)) {
    throw new DiscoveryError("INVALID_URL", { message: "The URL contains whitespace or control characters." });
  }

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new DiscoveryError("INVALID_URL", { message: "The URL is malformed." });
  }

  const decision = evaluateRequestTarget(url, policy, { requireAuthorisedDomain: true });
  if (decision.allowed) {
    url.hash = "";
    return url;
  }

  switch (decision.reason) {
    case "unsupported_protocol":
      throw new DiscoveryError("INVALID_URL", { message: "Only http and https URLs are supported." });
    case "embedded_credentials":
      throw new DiscoveryError("INVALID_URL", { message: "URLs must not contain embedded credentials." });
    case "port_not_allowed":
      throw new DiscoveryError("INVALID_URL", {
        message: "The URL port is not permitted for discovery.",
        details: { allowedPorts: [...policy.allowedPorts].sort((a, b) => a - b).map(String) }
      });
    case "reserved_hostname":
    case "blocked_ip":
      throw new DiscoveryError("DESTINATION_BLOCKED");
    case "domain_not_authorised":
      throw new DiscoveryError("DOMAIN_NOT_AUTHORISED", {
        message:
          policy.allowedDomains.length === 0
            ? "No domains are authorised for discovery. Configure DISCOVERY_ALLOWED_DOMAINS."
            : "The domain is not authorised for discovery."
      });
    default:
      throw new DiscoveryError("INVALID_URL");
  }
}

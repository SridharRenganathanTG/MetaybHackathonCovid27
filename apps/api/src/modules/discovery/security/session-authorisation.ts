import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { DiscoveryError } from "../discovery.errors.js";
import { resolveAllowedAddresses, ResolutionError, type HostResolver } from "./dns-guard.js";
import { NO_PRIVATE_NETWORK_EXCEPTIONS } from "./ip-policy.js";
import {
  effectivePort,
  evaluateRequestTarget,
  isReservedHostname,
  normaliseHostname,
  validateDiscoveryUrl,
  type NetworkPolicy
} from "./network-policy.js";

/**
 * Session-scoped domain authorisation (additive to DISCOVERY_ALLOWED_DOMAINS).
 *
 * A prepare request for a host that is not configured can authorise exactly that host, on exactly that
 * port, for one discovery session, and later for the demonstrations of the graph it produced. A grant is
 * issued only when every configured rule other than the allowlist passes and, in addition:
 *  - the host is a DNS name (never an IP literal) and not a reserved or single-label name, and
 *  - every DNS answer is a public address: private-network exceptions never apply to granted hosts,
 *    neither now nor in the egress proxies (see exceptionsFor in network-policy.ts).
 *
 * A grant is used through proxy credentials (Proxy-Authorization: Basic <grantId>:<secret>). Both egress
 * proxies, the discovery browser's and the demonstration agent's, accept the same credentials and apply
 * the same session policy; requests without credentials are judged by the configured policy alone, as
 * before. Grants expire, are revocable, and are kept in memory only.
 */

export interface SessionAuthorisationConfig {
  enabled: boolean;
  /** Lifetime of the credential used by one discovery session (revoked when exploration ends). */
  discoveryTtlMs: number;
  /** Lifetime of one demonstration's credential (the agent revokes it when its session ends). */
  demoTtlMs: number;
  /** Most live credentials at once; issuing beyond it is refused, never evicting another session's. */
  maxGrants: number;
}

export interface SessionGrant {
  readonly grantId: string;
  readonly kind: "discovery" | "demo";
  readonly owner: string;
  readonly host: string;
  /**
   * Every host the grant covers: the submitted host and, when it also resolves to public addresses only, its
   * www/apex counterpart (sites commonly redirect between the two). Exact names only, never sub-domains.
   */
  readonly hosts: readonly string[];
  readonly port: number;
  readonly expiresAt: number;
  /** Graph the demo credential was issued for. */
  readonly graphId?: string;
}

export interface ProxyCredentials {
  username: string;
  password: string;
}

export interface IssuedGrant {
  grant: SessionGrant;
  credentials: ProxyCredentials;
  /** The configured policy plus this grant's host. */
  policy: NetworkPolicy;
}

/** What a graph prepared under a grant may be demonstrated on: the same host and port, same owner. */
interface GraphScope {
  owner: string;
  host: string;
  hosts: readonly string[];
  port: number;
  expiresAt: number;
}

/**
 * Hosted sign-in services a product's login form may post to (Firebase Authentication / Google Identity
 * Platform: the current and the legacy sign-in endpoints, and token refresh). Granted to a session only when
 * the prospect supplied a demo account, and only alongside the product's own host.
 */
export const SIGN_IN_SERVICE_HOSTS: readonly string[] = [
  "identitytoolkit.googleapis.com",
  "securetoken.googleapis.com",
  "www.googleapis.com"
];

export class SessionAuthorisationStore {
  private readonly grants = new Map<string, { grant: SessionGrant; secret: string }>();
  private readonly graphs = new Map<string, GraphScope>();
  private readonly now: () => number;

  constructor(
    readonly config: SessionAuthorisationConfig,
    private readonly base: NetworkPolicy,
    private readonly resolver: HostResolver,
    now?: () => number
  ) {
    this.now = now ?? Date.now;
  }

  get enabled(): boolean {
    return this.config.enabled;
  }

  get size(): number {
    this.sweep();
    return this.grants.size;
  }

  /**
   * Authorises the URL's host for one discovery session. Returns null when the configured policy already
   * allows the URL (no grant needed). Throws the same DiscoveryErrors as validateDiscoveryUrl otherwise.
   */
  async authoriseDiscovery(rawUrl: string, owner: string, options: { signIn?: boolean } = {}): Promise<IssuedGrant | null> {
    try {
      validateDiscoveryUrl(rawUrl, this.base);
      return null; // configured: nothing to grant
    } catch (error) {
      if (!(error instanceof DiscoveryError) || error.code !== "DOMAIN_NOT_AUTHORISED" || !this.enabled) throw error;
    }
    const url = new URL(rawUrl.trim());
    const host = normaliseHostname(url.hostname);
    // Every configured rule except the allowlist, then the stricter rules for granted hosts.
    const decision = evaluateRequestTarget(url, { ...this.base, privateNetworkExceptions: NO_PRIVATE_NETWORK_EXCEPTIONS }, { requireAuthorisedDomain: false });
    if (!decision.allowed) {
      throw decision.reason === "port_not_allowed"
        ? new DiscoveryError("INVALID_URL", { message: "The URL port is not permitted for discovery." })
        : new DiscoveryError("DESTINATION_BLOCKED");
    }
    if (isIP(host) !== 0 || isReservedHostname(host)) {
      throw new DiscoveryError("DESTINATION_BLOCKED", { message: "Only public domain names can be authorised for a session." });
    }
    try {
      await resolveAllowedAddresses(host, NO_PRIVATE_NETWORK_EXCEPTIONS, this.resolver);
    } catch (error) {
      if (error instanceof ResolutionError && error.reason === "blocked_ip") throw new DiscoveryError("DESTINATION_BLOCKED");
      throw new DiscoveryError("TARGET_UNREACHABLE", { message: "The domain could not be resolved." });
    }
    const hosts = [host];
    const counterpart = wwwCounterpart(host);
    if (counterpart && (await this.isPublicName(counterpart))) hosts.push(counterpart);
    // A product signed in to with a demo account may post its login to a hosted sign-in service rather than to
    // its own host. Only these exact, fixed hosts; never derived from the page; same strict DNS checks.
    if (options.signIn) {
      for (const service of SIGN_IN_SERVICE_HOSTS) {
        if (!hosts.includes(service) && (await this.isPublicName(service))) hosts.push(service);
      }
    }
    return this.issue({ kind: "discovery", owner, host, hosts, port: effectivePort(url), ttlMs: this.config.discoveryTtlMs });
  }

  /** The graph built from a session-authorised discovery may later be demonstrated on the same host. */
  bindGraph(graphId: string, grant: SessionGrant, graphExpiresAt: string): void {
    this.sweep();
    this.graphs.set(graphId, { owner: grant.owner, host: grant.host, hosts: grant.hosts, port: grant.port, expiresAt: Date.parse(graphExpiresAt) });
  }

  /**
   * A short-lived credential for one demonstration of a graph, for the same owner. Null when the graph's
   * origin is allowed by the configured policy (no grant needed). Throws GRAPH_NOT_FOUND for anyone else.
   * The caller must already have checked that the owner may read the graph.
   */
  issueDemo(graphId: string, owner: string, graphOrigin: string): IssuedGrant | null {
    this.sweep();
    let configured = true;
    try {
      validateDiscoveryUrl(graphOrigin, this.base);
    } catch {
      configured = false;
    }
    if (configured) return null;
    const scope = this.graphs.get(graphId);
    if (!scope) throw new DiscoveryError("DOMAIN_NOT_AUTHORISED", { message: "This graph's domain is not authorised for this session. Prepare it again." });
    if (scope.owner !== owner) throw new DiscoveryError("GRAPH_NOT_FOUND");
    const origin = new URL(graphOrigin);
    if (!scope.hosts.includes(normaliseHostname(origin.hostname)) || effectivePort(origin) !== scope.port) {
      throw new DiscoveryError("DOMAIN_NOT_AUTHORISED");
    }
    const ttlMs = Math.min(this.config.demoTtlMs, scope.expiresAt - this.now());
    if (ttlMs <= 0) throw new DiscoveryError("DOMAIN_NOT_AUTHORISED", { message: "This graph's domain authorisation has expired." });
    return this.issue({ kind: "demo", owner, host: scope.host, hosts: scope.hosts, port: scope.port, ttlMs, graphId });
  }

  /** The grant these proxy credentials belong to, if they are valid and current. */
  check(username: string, password: string): SessionGrant | undefined {
    const entry = this.grants.get(username);
    if (!entry) return undefined;
    if (entry.grant.expiresAt <= this.now()) {
      this.grants.delete(username);
      return undefined;
    }
    const a = Buffer.from(password);
    const b = Buffer.from(entry.secret);
    return a.length === b.length && timingSafeEqual(a, b) ? entry.grant : undefined;
  }

  /** Revokes a credential. Only its owner may revoke it; returns whether it existed for them. */
  revoke(grantId: string, owner?: string): boolean {
    const entry = this.grants.get(grantId);
    if (!entry || (owner !== undefined && entry.grant.owner !== owner)) return false;
    return this.grants.delete(grantId);
  }

  /** The configured policy plus one granted host. */
  policyFor(grant: SessionGrant): NetworkPolicy {
    return policyWithSessionHosts(this.base, grant.hosts);
  }

  clear(): void {
    this.grants.clear();
    this.graphs.clear();
  }

  private issue(input: { kind: SessionGrant["kind"]; owner: string; host: string; hosts: readonly string[]; port: number; ttlMs: number; graphId?: string }): IssuedGrant {
    this.sweep();
    if (this.grants.size >= this.config.maxGrants) {
      throw new DiscoveryError("RESOURCE_EXHAUSTED", { message: "Too many session authorisations are active. Retry later.", retryAfterSeconds: 60 });
    }
    const grant: SessionGrant = {
      grantId: randomUUID(),
      kind: input.kind,
      owner: input.owner,
      host: input.host,
      hosts: [...input.hosts],
      port: input.port,
      expiresAt: this.now() + input.ttlMs,
      ...(input.graphId ? { graphId: input.graphId } : {})
    };
    const secret = randomBytes(24).toString("base64url");
    this.grants.set(grant.grantId, { grant, secret });
    return { grant, credentials: { username: grant.grantId, password: secret }, policy: this.policyFor(grant) };
  }

  /** A DNS name that is not reserved and whose every address is public. */
  private async isPublicName(host: string): Promise<boolean> {
    if (isIP(host) !== 0 || isReservedHostname(host)) return false;
    try {
      await resolveAllowedAddresses(host, NO_PRIVATE_NETWORK_EXCEPTIONS, this.resolver);
      return true;
    } catch {
      return false;
    }
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, entry] of this.grants) if (entry.grant.expiresAt <= now) this.grants.delete(id);
    for (const [id, scope] of this.graphs) if (scope.expiresAt <= now) this.graphs.delete(id);
  }
}

/** Adds hosts (exact names, no sub-domains) to a policy, as strictly checked session hosts. Ports stay as configured. */
export function policyWithSessionHosts(base: NetworkPolicy, hosts: readonly string[]): NetworkPolicy {
  return {
    ...base,
    allowedDomains: [...base.allowedDomains, ...hosts.map((host) => ({ host, includeSubdomains: false }))],
    sessionHosts: new Set([...(base.sessionHosts ?? []), ...hosts])
  };
}

/** www.example.com <-> example.com; null for anything else (no other aliases are ever added). */
export function wwwCounterpart(host: string): string | null {
  if (host.startsWith("www.")) {
    const apex = host.slice(4);
    return apex.includes(".") ? apex : null;
  }
  return host.split(".").length >= 2 ? `www.${host}` : null;
}

/** Basic proxy credentials from a Proxy-Authorization header, if well formed. */
export function parseProxyAuthorization(header: string | string[] | undefined): ProxyCredentials | undefined {
  const value = Array.isArray(header) ? header[0] : header;
  const match = /^Basic\s+([A-Za-z0-9+/=]{1,512})$/i.exec(value?.trim() ?? "");
  if (!match) return undefined;
  const decoded = Buffer.from(match[1]!, "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  if (colon <= 0) return undefined;
  return { username: decoded.slice(0, colon), password: decoded.slice(colon + 1) };
}

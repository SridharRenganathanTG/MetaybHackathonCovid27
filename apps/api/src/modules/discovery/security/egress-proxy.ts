import http from "node:http";
import net, { isIP } from "node:net";
import type { Duplex } from "node:stream";
import { resolveAllowedAddresses, ResolutionError, type HostResolver } from "./dns-guard.js";
import {
  effectivePort,
  evaluateRequestTarget,
  exceptionsFor,
  normaliseHostname,
  type NetworkPolicy,
  type RequestBlockReason
} from "./network-policy.js";
import { parseProxyAuthorization, type SessionAuthorisationStore } from "./session-authorisation.js";

/**
 * Loopback-only forward proxy that is the single egress path for the
 * discovery browser (Chromium is launched with --proxy-server pointing here
 * and loopback is not bypassed).
 *
 * For every request, redirect hop and TLS tunnel it:
 *  1. applies the shared network policy (protocol, port, reserved names,
 *     authorised domains in strict mode),
 *  2. resolves DNS itself and rejects the request if any resolved address is
 *     private, reserved, link-local or a metadata endpoint,
 *  3. connects to the vetted IP address, so a second DNS answer (DNS
 *     rebinding) can never be used by the browser.
 *
 * This is an application-level egress control. Production deployments should
 * additionally enforce egress at the network layer (container network policy,
 * firewall or VPC egress rules) so that a browser or proxy bug cannot bypass it.
 */

export type EgressDenialReason =
  | RequestBlockReason
  | "dns_failure"
  | "dns_timeout"
  | "no_addresses"
  | "connect_failed"
  | "malformed_request";

export interface EgressEvent {
  type: "allowed" | "denied";
  host: string;
  port: number;
  reason?: EgressDenialReason;
  address?: string;
}

export interface EgressDenialRecord {
  host: string;
  port: number;
  reason: EgressDenialReason;
  at: number;
}

export interface EgressProxyOptions {
  policy: NetworkPolicy;
  resolver: HostResolver;
  connectTimeoutMs?: number;
  idleTimeoutMs?: number;
  /** Loopback port to listen on; 0 (default) picks a free port. */
  listenPort?: number;
  /** Listen address: loopback unless the agent runs as a separate service on a private network. */
  listenHost?: string;
  /**
   * Session-scoped authorisation. With it, a request carrying a valid grant's proxy credentials is judged
   * by the configured policy plus that grant's host; a request refused by the configured policy without
   * credentials is answered 407, so a browser holding credentials sends them. Without it, nothing changes.
   */
  authorisations?: SessionAuthorisationStore;
}

const AUTH_CHALLENGE = 'Basic realm="metamate-egress"';

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
]);

const MAX_DENIAL_RECORDS = 500;
const DENIAL_RECORD_TTL_MS = 5 * 60_000;

/** Denials caused by policy (as opposed to the destination being unreachable). */
export const POLICY_DENIAL_REASONS: ReadonlySet<EgressDenialReason> = new Set<EgressDenialReason>([
  "unsupported_protocol",
  "embedded_credentials",
  "port_not_allowed",
  "reserved_hostname",
  "blocked_ip",
  "domain_not_authorised"
]);

type Authorisation =
  | { ok: true; address: string }
  | { ok: false; reason: EgressDenialReason; challenge?: boolean };

function filterHeaders(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const result: http.OutgoingHttpHeaders = {};
  const connectionTokens = String(headers.connection ?? "")
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (value === undefined || HOP_BY_HOP_HEADERS.has(lower) || connectionTokens.includes(lower)) continue;
    result[lower] = value;
  }
  return result;
}

function hostForUrl(host: string): string {
  return isIP(host) === 6 ? `[${host}]` : host;
}

export class EgressProxy {
  private server: http.Server | null = null;
  private starting: Promise<string> | null = null;
  private readonly sockets = new Set<Duplex>();
  private readonly denials = new Map<string, EgressDenialRecord>();
  private readonly listeners = new Set<(event: EgressEvent) => void>();
  private readonly connectTimeoutMs: number;
  private readonly idleTimeoutMs: number;

  constructor(private readonly options: EgressProxyOptions) {
    this.connectTimeoutMs = options.connectTimeoutMs ?? 15_000;
    this.idleTimeoutMs = options.idleTimeoutMs ?? 60_000;
  }

  /** Starts the proxy (idempotent) and returns its server URL. */
  start(): Promise<string> {
    if (this.starting) return this.starting;
    this.starting = new Promise<string>((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handleHttpRequest(req, res);
      });
      server.on("connect", (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
        void this.handleConnect(req, socket, head);
      });
      // Plain-HTTP upgrades (e.g. ws:// without CONNECT) are not supported.
      server.on("upgrade", (_req: http.IncomingMessage, socket: Duplex) => socket.destroy());
      server.on("connection", (socket: net.Socket) => this.track(socket));
      server.on("clientError", (_error, socket: Duplex) => socket.destroy());
      server.once("error", (error) => {
        this.starting = null;
        reject(error);
      });
      const host = this.options.listenHost ?? "127.0.0.1";
      server.listen(this.options.listenPort ?? 0, host, () => {
        const address = server.address() as net.AddressInfo;
        this.server = server;
        // This process reaches it over loopback whatever the listen address ("::" and "0.0.0.0" include loopback).
        resolve(host === "::1" ? `http://[::1]:${address.port}` : `http://127.0.0.1:${address.port}`);
      });
    });
    return this.starting;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.starting = null;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  onEvent(listener: (event: EgressEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Most recent denial for host:port since the given timestamp, if any. */
  findDenial(hostname: string, port: number, sinceMs: number): EgressDenialRecord | undefined {
    const record = this.denials.get(`${normaliseHostname(hostname)}:${port}`);
    return record && record.at >= sinceMs ? record : undefined;
  }

  /** Most recent policy (not connectivity) denial since the given timestamp. */
  latestPolicyDenialSince(sinceMs: number): EgressDenialRecord | undefined {
    let latest: EgressDenialRecord | undefined;
    for (const record of this.denials.values()) {
      if (record.at >= sinceMs && POLICY_DENIAL_REASONS.has(record.reason) && (!latest || record.at >= latest.at)) {
        latest = record;
      }
    }
    return latest;
  }

  get openSocketCount(): number {
    return this.sockets.size;
  }

  /** Returns false when the socket was already tracked (keep-alive reuse). */
  private track(socket: Duplex): boolean {
    if (this.sockets.has(socket)) return false;
    this.sockets.add(socket);
    socket.once("close", () => this.sockets.delete(socket));
    return true;
  }

  private emit(event: EgressEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // listeners must not affect proxy behaviour
      }
    }
  }

  private recordDenial(host: string, port: number, reason: EgressDenialReason): void {
    const now = Date.now();
    if (this.denials.size >= MAX_DENIAL_RECORDS) {
      // Map iteration is insertion order, so the first entries are the oldest.
      for (const [key, record] of this.denials) {
        const expired = now - record.at > DENIAL_RECORD_TTL_MS;
        if (!expired && this.denials.size < MAX_DENIAL_RECORDS / 2) break;
        this.denials.delete(key);
      }
    }
    const normalised = normaliseHostname(host);
    const key = `${normalised}:${port}`;
    this.denials.delete(key); // re-insert so the record moves to the newest position
    this.denials.set(key, { host: normalised, port, reason, at: now });
    this.emit({ type: "denied", host: normalised, port, reason });
  }

  /** The policy for a request: the configured one, or with a session grant's host when its credentials are valid. */
  private policyFor(header: string | string[] | undefined): { policy: NetworkPolicy; credentials: "none" | "valid" | "invalid" } {
    const store = this.options.authorisations;
    if (!store?.enabled || header === undefined) return { policy: this.options.policy, credentials: "none" };
    const credentials = parseProxyAuthorization(header);
    const grant = credentials && store.check(credentials.username, credentials.password);
    return grant ? { policy: store.policyFor(grant), credentials: "valid" } : { policy: this.options.policy, credentials: "invalid" };
  }

  private async authorise(hostname: string, port: number, proxyAuthorization?: string | string[]): Promise<Authorisation> {
    const { policy, credentials } = this.policyFor(proxyAuthorization);
    const result = await this.authoriseWith(policy, hostname, port);
    // Refused without credentials: ask for them (a browser holding a session grant then retries with it).
    if (!result.ok && result.reason === "domain_not_authorised" && credentials === "none" && this.options.authorisations?.enabled) {
      return { ...result, challenge: true };
    }
    return result;
  }

  private async authoriseWith(policy: NetworkPolicy, hostname: string, port: number): Promise<Authorisation> {
    const host = normaliseHostname(hostname);
    let probe: URL;
    try {
      probe = new URL(`http://${hostForUrl(host)}:${port}/`);
    } catch {
      return { ok: false, reason: "malformed_request" };
    }
    // Port is checked explicitly because the URL parser drops default ports.
    const decision = evaluateRequestTarget(probe, policy, {
      requireAuthorisedDomain: !policy.allowThirdPartySubresources
    });
    if (!policy.allowedPorts.has(port)) return { ok: false, reason: "port_not_allowed" };
    if (!decision.allowed) return { ok: false, reason: decision.reason ?? "malformed_request" };

    try {
      const addresses = await resolveAllowedAddresses(host, exceptionsFor(host, policy), this.options.resolver);
      return { ok: true, address: addresses[0]! };
    } catch (error) {
      if (error instanceof ResolutionError) return { ok: false, reason: error.reason };
      return { ok: false, reason: "dns_failure" };
    }
  }

  private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    let target: URL;
    try {
      target = new URL(req.url ?? "");
    } catch {
      res.writeHead(400, { "content-type": "text/plain" }).end("Bad proxy request");
      return;
    }
    if (target.protocol !== "http:" || target.username || target.password) {
      this.recordDenial(target.hostname, effectivePort(target), "unsupported_protocol");
      res.writeHead(403, { "content-type": "text/plain" }).end("Blocked by discovery egress policy");
      return;
    }

    const port = effectivePort(target);
    const authorisation = await this.authorise(target.hostname, port, req.headers["proxy-authorization"]);
    if (!authorisation.ok) {
      this.recordDenial(target.hostname, port, authorisation.reason);
      if (authorisation.challenge) {
        res.writeHead(407, { "proxy-authenticate": AUTH_CHALLENGE, "content-type": "text/plain", "x-metamate-egress": "denied" }).end("Proxy authentication required");
        return;
      }
      const status = POLICY_DENIAL_REASONS.has(authorisation.reason) ? 403 : 502;
      res
        .writeHead(status, { "content-type": "text/plain", "x-metamate-egress": "denied" })
        .end("Blocked by discovery egress policy");
      return;
    }
    this.emit({ type: "allowed", host: normaliseHostname(target.hostname), port, address: authorisation.address });

    const headers = filterHeaders(req.headers);
    headers.host = target.host;
    const upstream = http.request(
      {
        host: authorisation.address,
        port,
        method: req.method,
        path: `${target.pathname}${target.search}`,
        headers,
        setHost: false,
        timeout: this.connectTimeoutMs
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, filterHeaders(upstreamRes.headers));
        upstreamRes.pipe(res);
        upstreamRes.on("error", () => res.destroy());
      }
    );
    upstream.on("socket", (socket) => {
      // Pooled keep-alive sockets emit "socket" once per request; register listeners only once.
      if (this.track(socket)) socket.setTimeout(this.idleTimeoutMs, () => socket.destroy());
    });
    upstream.on("timeout", () => upstream.destroy(new Error("upstream timeout")));
    upstream.on("error", () => {
      if (!res.headersSent) {
        this.recordDenial(target.hostname, port, "connect_failed");
        res
          .writeHead(502, { "content-type": "text/plain", "x-metamate-egress": "denied" })
          .end("Upstream connection failed");
      } else {
        res.destroy();
      }
    });
    req.on("error", () => upstream.destroy());
    req.pipe(upstream);
  }

  private async handleConnect(req: http.IncomingMessage, clientSocket: Duplex, head: Buffer): Promise<void> {
    this.track(clientSocket);
    clientSocket.on("error", () => clientSocket.destroy());

    const authority = req.url ?? "";
    let target: URL;
    try {
      target = new URL(`http://${authority}`);
    } catch {
      clientSocket.end("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    // CONNECT authorities must carry an explicit port and nothing else.
    if (!/:\d+$/.test(authority) || target.pathname !== "/" || target.username || target.search) {
      clientSocket.end("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const port = Number(authority.slice(authority.lastIndexOf(":") + 1));

    const authorisation = await this.authorise(target.hostname, port, req.headers["proxy-authorization"]);
    if (!authorisation.ok) {
      this.recordDenial(target.hostname, port, authorisation.reason);
      if (authorisation.challenge) {
        clientSocket.end(`HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: ${AUTH_CHALLENGE}\r\nx-metamate-egress: denied\r\nContent-Length: 0\r\n\r\n`);
        return;
      }
      const status = POLICY_DENIAL_REASONS.has(authorisation.reason) ? "403 Forbidden" : "502 Bad Gateway";
      clientSocket.end(`HTTP/1.1 ${status}\r\nx-metamate-egress: denied\r\nContent-Length: 0\r\n\r\n`);
      return;
    }
    if (clientSocket.destroyed) return;
    this.emit({ type: "allowed", host: normaliseHostname(target.hostname), port, address: authorisation.address });

    const upstream = net.connect({ host: authorisation.address, port });
    this.track(upstream);
    let connected = false;
    upstream.setTimeout(this.connectTimeoutMs, () => upstream.destroy(new Error("connect timeout")));
    upstream.once("connect", () => {
      connected = true;
      upstream.setTimeout(this.idleTimeoutMs, () => upstream.destroy());
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on("error", () => {
      if (!connected) {
        this.recordDenial(target.hostname, port, "connect_failed");
        clientSocket.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n");
      } else {
        clientSocket.destroy();
      }
    });
    upstream.on("close", () => clientSocket.destroy());
    clientSocket.on("close", () => upstream.destroy());
  }
}

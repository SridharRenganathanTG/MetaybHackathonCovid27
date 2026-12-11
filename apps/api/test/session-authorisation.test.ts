import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { after, before, describe, it } from "node:test";
import { DiscoveryError } from "../src/modules/discovery/discovery.errors.js";
import type { HostResolver } from "../src/modules/discovery/security/dns-guard.js";
import { EgressProxy } from "../src/modules/discovery/security/egress-proxy.js";
import { parsePrivateNetworkExceptions } from "../src/modules/discovery/security/ip-policy.js";
import { evaluateRequestTarget, parseDomainRule, type NetworkPolicy } from "../src/modules/discovery/security/network-policy.js";
import {
  parseProxyAuthorization,
  SessionAuthorisationStore,
  type SessionAuthorisationConfig
} from "../src/modules/discovery/security/session-authorisation.js";

/**
 * Phase 8: session-scoped domain authorisation. Fake DNS only: nothing here reaches the network.
 * public.test resolves to a public address; the other names model the SSRF cases a grant must refuse.
 */
const resolver: HostResolver = async (hostname) => {
  switch (hostname) {
    case "public.test":
    case "www.public.test":
    case "second.test":
    case "identitytoolkit.googleapis.com":
    case "securetoken.googleapis.com":
    case "www.googleapis.com":
      return ["93.184.216.34"];
    case "allowed.test":
      return ["127.0.0.1"];
    case "twin.test":
      return ["93.184.216.35"];
    case "www.twin.test":
      return ["10.1.2.3"];
    case "private.test":
      return ["10.0.0.5"];
    case "loopback.test":
      return ["127.0.0.1"];
    case "metadata.test":
      return ["169.254.169.254"];
    case "mixed.test":
      return ["93.184.216.34", "192.168.1.1"];
    default:
      throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: "ENOTFOUND" });
  }
};

const basePolicy: NetworkPolicy = {
  allowedDomains: ["allowed.test"].map(parseDomainRule),
  allowedPorts: new Set([80, 443]),
  // A loopback exception is configured, as in local development: it must never apply to granted hosts.
  privateNetworkExceptions: parsePrivateNetworkExceptions(["127.0.0.1/32"]),
  allowThirdPartySubresources: false
};

const enabled: SessionAuthorisationConfig = { enabled: true, discoveryTtlMs: 60_000, demoTtlMs: 120_000, maxGrants: 5 };

function store(config: Partial<SessionAuthorisationConfig> = {}, clock?: { t: number }) {
  return new SessionAuthorisationStore({ ...enabled, ...config }, basePolicy, resolver, clock ? () => clock.t : undefined);
}

async function rejectsWith(promise: Promise<unknown> | (() => unknown), code: string) {
  await assert.rejects(async () => (typeof promise === "function" ? promise() : promise), (error: unknown) => {
    assert.ok(error instanceof DiscoveryError, `expected DiscoveryError, got ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
}

const basic = (username: string, password: string) => `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;

describe("Session authorisation store", () => {
  it("needs no grant for configured domains and refuses everything when disabled", async () => {
    assert.equal(await store().authoriseDiscovery("https://allowed.test/", "alice"), null);
    await rejectsWith(store({ enabled: false }).authoriseDiscovery("https://public.test/", "alice"), "DOMAIN_NOT_AUTHORISED");
  });

  it("adds the fixed sign-in service hosts only when the session signs in with a demo account", async () => {
    const s = store();
    const plain = await s.authoriseDiscovery("https://public.test/", "alice");
    assert.ok(plain);
    assert.deepEqual(plain.grant.hosts, ["public.test", "www.public.test"]);
    const withLogin = await s.authoriseDiscovery("https://public.test/", "alice", { signIn: true });
    assert.ok(withLogin);
    assert.deepEqual(withLogin.grant.hosts, [
      "public.test",
      "www.public.test",
      "identitytoolkit.googleapis.com",
      "securetoken.googleapis.com",
      "www.googleapis.com"
    ]);
    const allowed = (url: string) => evaluateRequestTarget(new URL(url), withLogin.policy, { requireAuthorisedDomain: true }).allowed;
    assert.equal(allowed("https://www.googleapis.com/identitytoolkit/v3/relyingparty/verifyPassword"), true);
    // Exact hosts only: no other Google API host and no sub-domain wildcard.
    assert.equal(allowed("https://storage.googleapis.com/x"), false);
    assert.equal(allowed("https://evil.www.googleapis.com/x"), false);
  });

  it("grants exactly one public host and port, for one owner", async () => {
    const s = store();
    const issued = await s.authoriseDiscovery("https://public.test/start", "alice");
    assert.ok(issued);
    assert.equal(issued.grant.host, "public.test");
    assert.equal(issued.grant.port, 443);
    assert.equal(issued.grant.kind, "discovery");
    assert.equal(issued.grant.owner, "alice");
    assert.ok(issued.credentials.password.length >= 32);
    assert.deepEqual(s.check(issued.credentials.username, issued.credentials.password), issued.grant);

    // The session policy allows that host and its public www counterpart only: not other sub-domains, hosts or ports.
    assert.deepEqual(issued.grant.hosts, ["public.test", "www.public.test"]);
    const allowed = (url: string) => evaluateRequestTarget(new URL(url), issued.policy, { requireAuthorisedDomain: true }).allowed;
    assert.equal(allowed("https://public.test/x"), true);
    assert.equal(allowed("https://www.public.test/x"), true);
    assert.equal(allowed("https://api.public.test/x"), false);
    assert.equal(allowed("https://www.www.public.test/x"), false);
    assert.equal(allowed("https://second.test/x"), false);
    assert.equal(allowed("https://public.test:6379/x"), false);
    // The configured policy itself is unchanged.
    assert.equal(evaluateRequestTarget(new URL("https://public.test/"), basePolicy, { requireAuthorisedDomain: true }).allowed, false);
  });

  it("adds the www counterpart only when it resolves to public addresses only", async () => {
    const s = store();
    assert.deepEqual((await s.authoriseDiscovery("https://twin.test/", "a"))!.grant.hosts, ["twin.test"]);
    assert.deepEqual((await s.authoriseDiscovery("https://www.public.test/", "a"))!.grant.hosts, ["www.public.test", "public.test"]);
    assert.deepEqual((await s.authoriseDiscovery("https://second.test/", "a"))!.grant.hosts, ["second.test"]);
  });

  it("refuses IP literals, reserved names, private DNS answers and disallowed ports", async () => {
    const s = store();
    await rejectsWith(s.authoriseDiscovery("http://93.184.216.34/", "a"), "DESTINATION_BLOCKED");
    await rejectsWith(s.authoriseDiscovery("http://127.0.0.1/", "a"), "DESTINATION_BLOCKED");
    await rejectsWith(s.authoriseDiscovery("http://[::1]/", "a"), "DESTINATION_BLOCKED");
    await rejectsWith(s.authoriseDiscovery("http://localhost/", "a"), "DESTINATION_BLOCKED");
    await rejectsWith(s.authoriseDiscovery("http://intranet/", "a"), "DESTINATION_BLOCKED");
    await rejectsWith(s.authoriseDiscovery("http://private.test/", "a"), "DESTINATION_BLOCKED");
    // Loopback is a configured exception for configured domains, never for a granted host.
    await rejectsWith(s.authoriseDiscovery("http://loopback.test/", "a"), "DESTINATION_BLOCKED");
    await rejectsWith(s.authoriseDiscovery("http://metadata.test/", "a"), "DESTINATION_BLOCKED");
    await rejectsWith(s.authoriseDiscovery("http://mixed.test/", "a"), "DESTINATION_BLOCKED");
    await rejectsWith(s.authoriseDiscovery("https://public.test:8443/", "a"), "INVALID_URL");
    await rejectsWith(s.authoriseDiscovery("https://user:pw@public.test/", "a"), "INVALID_URL");
    await rejectsWith(s.authoriseDiscovery("ftp://public.test/", "a"), "INVALID_URL");
    await rejectsWith(s.authoriseDiscovery("https://unknown.test/", "a"), "TARGET_UNREACHABLE");
    assert.equal(s.size, 0);
  });

  it("rejects wrong secrets, unknown ids and expired grants", async () => {
    const clock = { t: 1_000_000 };
    const s = store({}, clock);
    const issued = (await s.authoriseDiscovery("https://public.test/", "alice"))!;
    assert.equal(s.check(issued.credentials.username, "wrong"), undefined);
    assert.equal(s.check(issued.credentials.username, `${issued.credentials.password}x`), undefined);
    assert.equal(s.check("00000000-0000-4000-8000-000000000000", issued.credentials.password), undefined);
    clock.t += enabled.discoveryTtlMs;
    assert.equal(s.check(issued.credentials.username, issued.credentials.password), undefined);
    assert.equal(s.size, 0);
  });

  it("revokes only for the owner", async () => {
    const s = store();
    const issued = (await s.authoriseDiscovery("https://public.test/", "alice"))!;
    assert.equal(s.revoke(issued.grant.grantId, "mallory"), false);
    assert.ok(s.check(issued.credentials.username, issued.credentials.password));
    assert.equal(s.revoke(issued.grant.grantId, "alice"), true);
    assert.equal(s.check(issued.credentials.username, issued.credentials.password), undefined);
  });

  it("refuses new grants at the limit instead of evicting another session's", async () => {
    const s = store({ maxGrants: 2 });
    const first = (await s.authoriseDiscovery("https://public.test/", "a"))!;
    await s.authoriseDiscovery("https://second.test/", "b");
    await rejectsWith(s.authoriseDiscovery("https://public.test/", "c"), "RESOURCE_EXHAUSTED");
    assert.ok(s.check(first.credentials.username, first.credentials.password));
  });

  it("issues demo credentials only for a bound graph, its owner and its origin", async () => {
    const clock = { t: 1_000_000 };
    const s = store({}, clock);
    const discovery = (await s.authoriseDiscovery("https://public.test/", "alice"))!;
    const graphExpiresAt = new Date(clock.t + 60_000).toISOString();
    s.bindGraph("g1", discovery.grant, graphExpiresAt);
    s.revoke(discovery.grant.grantId);

    assert.equal(s.issueDemo("g-configured", "alice", "https://allowed.test"), null);
    assert.throws(() => s.issueDemo("g-unbound", "alice", "https://public.test"), /not authorised/);
    assert.throws(() => s.issueDemo("g1", "mallory", "https://public.test"), (e: unknown) => (e as DiscoveryError).code === "GRAPH_NOT_FOUND");
    assert.throws(() => s.issueDemo("g1", "alice", "https://second.test"), (e: unknown) => (e as DiscoveryError).code === "DOMAIN_NOT_AUTHORISED");

    const demo = s.issueDemo("g1", "alice", "https://public.test")!;
    assert.equal(demo.grant.kind, "demo");
    assert.equal(demo.grant.host, "public.test");
    assert.equal(demo.grant.graphId, "g1");
    assert.equal(demo.grant.expiresAt, Date.parse(graphExpiresAt), "a demo credential never outlives its graph");

    clock.t += 60_000;
    assert.throws(() => s.issueDemo("g1", "alice", "https://public.test"), (e: unknown) => (e as DiscoveryError).code === "DOMAIN_NOT_AUTHORISED");
  });

  it("parses only well-formed Basic proxy credentials", () => {
    assert.deepEqual(parseProxyAuthorization(basic("id", "se:cret")), { username: "id", password: "se:cret" });
    assert.equal(parseProxyAuthorization(undefined), undefined);
    assert.equal(parseProxyAuthorization("Bearer abc"), undefined);
    assert.equal(parseProxyAuthorization(`Basic ${Buffer.from("nocolon").toString("base64")}`), undefined);
    assert.equal(parseProxyAuthorization(`Basic ${"A".repeat(600)}`), undefined);
  });
});

/** Raw request through the proxy; returns status and the challenge header. */
function proxiedGet(proxyUrl: string, target: string, auth?: string): Promise<{ status: number; challenge?: string }> {
  const proxy = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { host: new URL(target).host };
    if (auth) headers["proxy-authorization"] = auth;
    const req = http.request({ host: proxy.hostname, port: proxy.port, method: "GET", path: target, headers }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode ?? 0, challenge: res.headers["proxy-authenticate"] as string | undefined }));
    });
    req.on("error", reject);
    req.end();
  });
}

function connectResponse(proxyUrl: string, authority: string, auth?: string): Promise<string> {
  const proxy = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(proxy.port), proxy.hostname, () => {
      socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${auth ? `Proxy-Authorization: ${auth}\r\n` : ""}\r\n`);
    });
    socket.once("data", (data) => {
      resolve(data.toString());
      socket.destroy();
    });
    socket.on("error", reject);
  });
}

type Authorise = (hostname: string, port: number, header?: string) => Promise<{ ok: boolean; reason?: string; address?: string }>;
const authoriseOf = (proxy: EgressProxy): Authorise => {
  const target = proxy as unknown as { authorise: Authorise };
  return target.authorise.bind(target);
};

describe("Egress proxy with session authorisation", () => {
  let s: SessionAuthorisationStore;
  let proxy: EgressProxy;
  let disabledProxy: EgressProxy;
  let proxyUrl: string;
  let disabledUrl: string;

  before(async () => {
    s = store();
    proxy = new EgressProxy({ policy: basePolicy, resolver, authorisations: s });
    disabledProxy = new EgressProxy({ policy: basePolicy, resolver, authorisations: store({ enabled: false }) });
    proxyUrl = await proxy.start();
    disabledUrl = await disabledProxy.start();
  });

  after(async () => {
    await proxy.stop();
    await disabledProxy.stop();
  });

  it("allows the granted host only with valid credentials, pinned to its public address", async () => {
    const issued = (await s.authoriseDiscovery("https://public.test/", "alice"))!;
    const header = basic(issued.credentials.username, issued.credentials.password);
    const authorise = authoriseOf(proxy);
    assert.deepEqual(await authorise("public.test", 443, header), { ok: true, address: "93.184.216.34" });
    assert.equal((await authorise("public.test", 443)).ok, false);
    assert.equal((await authorise("public.test", 443, basic(issued.credentials.username, "wrong"))).ok, false);
    // The grant does not extend to other hosts, sub-domains or ports.
    assert.equal((await authorise("second.test", 443, header)).reason, "domain_not_authorised");
    assert.equal((await authorise("api.public.test", 443, header)).reason, "domain_not_authorised");
    assert.equal((await authorise("www.public.test", 443, header)).ok, true);
    assert.equal((await authorise("public.test", 6379, header)).reason, "port_not_allowed");
    // Configured hosts keep their configured exceptions with or without credentials.
    assert.equal((await authorise("allowed.test", 443, header)).ok, true);
    assert.equal((await authorise("allowed.test", 443)).ok, true);
    s.revoke(issued.grant.grantId);
    assert.equal((await authorise("public.test", 443, header)).ok, false);
  });

  it("challenges credential-less requests for unconfigured hosts with 407, and denies invalid credentials with 403", async () => {
    const plain = await proxiedGet(proxyUrl, "http://public.test/x");
    assert.equal(plain.status, 407);
    assert.equal(plain.challenge, 'Basic realm="metamate-egress"');
    assert.match(await connectResponse(proxyUrl, "public.test:443"), /^HTTP\/1\.1 407 [\s\S]*Proxy-Authenticate: Basic realm="metamate-egress"/);

    const invalid = basic("00000000-0000-4000-8000-000000000000", "nope");
    assert.equal((await proxiedGet(proxyUrl, "http://public.test/x", invalid)).status, 403);
    assert.match(await connectResponse(proxyUrl, "public.test:443", invalid), /^HTTP\/1\.1 403 /);
    assert.equal(proxy.findDenial("public.test", 443, 0)?.reason, "domain_not_authorised");
  });

  it("never challenges for SSRF denials, even with credentials", async () => {
    const issued = (await s.authoriseDiscovery("https://public.test/", "alice"))!;
    const header = basic(issued.credentials.username, issued.credentials.password);
    assert.match(await connectResponse(proxyUrl, "169.254.169.254:443"), /^HTTP\/1\.1 403 /);
    assert.match(await connectResponse(proxyUrl, "private.test:443", header), /^HTTP\/1\.1 403 /);
    assert.equal((await proxiedGet(proxyUrl, "http://localhost/", header)).status, 403);
    s.revoke(issued.grant.grantId);
  });

  it("behaves exactly as before when the feature is disabled", async () => {
    const plain = await proxiedGet(disabledUrl, "http://public.test/x");
    assert.equal(plain.status, 403);
    assert.equal(plain.challenge, undefined);
    assert.match(await connectResponse(disabledUrl, "public.test:443"), /^HTTP\/1\.1 403 /);
  });
});

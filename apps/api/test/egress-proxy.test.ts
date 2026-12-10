import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { after, before, describe, it } from "node:test";
import { parsePrivateNetworkExceptions } from "../src/modules/discovery/security/ip-policy.js";
import { EgressProxy } from "../src/modules/discovery/security/egress-proxy.js";
import { parseDomainRule, type NetworkPolicy } from "../src/modules/discovery/security/network-policy.js";
import { createTestResolver } from "./helpers/test-env.js";
import { startSyntheticSite, type SyntheticSite } from "./helpers/synthetic-site.js";

/** Send a plain HTTP request through the proxy (absolute-form request target). */
function proxiedGet(proxyUrl: string, target: string): Promise<{ status: number; body: string; egress?: string }> {
  const proxy = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: proxy.hostname, port: proxy.port, method: "GET", path: target, headers: { host: new URL(target).host } },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body, egress: res.headers["x-metamate-egress"] as string | undefined }));
      }
    );
    req.on("error", reject);
    req.end();
  });
}

/** Issue a CONNECT and return the proxy's status line. */
function connectStatus(proxyUrl: string, authority: string): Promise<string> {
  const proxy = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(proxy.port), proxy.hostname, () => {
      socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
    });
    socket.once("data", (data) => {
      resolve(data.toString().split("\r\n")[0] ?? "");
      socket.destroy();
    });
    socket.on("error", reject);
  });
}

describe("Egress proxy", () => {
  let site: SyntheticSite;
  let proxy: EgressProxy;
  let proxyUrl: string;

  before(async () => {
    site = await startSyntheticSite();
    const policy: NetworkPolicy = {
      allowedDomains: ["allowed.test", "*.allowed.test"].map(parseDomainRule),
      allowedPorts: new Set([80, 443, site.port]),
      privateNetworkExceptions: parsePrivateNetworkExceptions(["127.0.0.1/32"]),
      allowThirdPartySubresources: false
    };
    proxy = new EgressProxy({ policy, resolver: createTestResolver() });
    proxyUrl = await proxy.start();
  });

  after(async () => {
    await proxy.stop();
    await site.close();
  });

  it("forwards authorised requests to the vetted address", async () => {
    const response = await proxiedGet(proxyUrl, `http://allowed.test:${site.port}/generic`);
    assert.equal(response.status, 200);
    assert.match(response.body, /Generic page/);
    assert.ok(site.requests.some((r) => r.path === "/generic" && r.host === `allowed.test:${site.port}`));
  });

  it("denies hosts outside the allowlist in strict mode", async () => {
    const response = await proxiedGet(proxyUrl, `http://other.test:${site.port}/should-not-arrive`);
    assert.equal(response.status, 403);
    assert.equal(response.egress, "denied");
    assert.equal(proxy.findDenial("other.test", site.port, 0)?.reason, "domain_not_authorised");
  });

  it("denies hosts that resolve to private or metadata addresses (DNS-based SSRF)", async () => {
    const internal = await proxiedGet(proxyUrl, `http://internal.allowed.test:${site.port}/x`);
    assert.equal(internal.status, 403);
    assert.equal(proxy.findDenial("internal.allowed.test", site.port, 0)?.reason, "blocked_ip");
    const mixed = await proxiedGet(proxyUrl, `http://mixed.allowed.test:${site.port}/x`);
    assert.equal(mixed.status, 403);
  });

  it("re-resolves on every request so a DNS rebind is caught", async () => {
    const first = await proxiedGet(proxyUrl, `http://rebind.allowed.test:${site.port}/first`);
    assert.equal(first.status, 200);
    const second = await proxiedGet(proxyUrl, `http://rebind.allowed.test:${site.port}/second`);
    assert.equal(second.status, 403);
    assert.ok(!site.requests.some((r) => r.path === "/second"));
  });

  it("denies disallowed ports and unresolvable hosts", async () => {
    assert.equal((await proxiedGet(proxyUrl, "http://allowed.test:6379/")).status, 403);
    assert.equal((await proxiedGet(proxyUrl, `http://missing.allowed.test:${site.port}/`)).status, 502);
  });

  it("applies the same policy to CONNECT tunnels", async () => {
    assert.match(await connectStatus(proxyUrl, `allowed.test:${site.port}`), / 200 /);
    assert.match(await connectStatus(proxyUrl, "169.254.169.254:443"), / 403 /);
    assert.match(await connectStatus(proxyUrl, "other.test:443"), / 403 /);
    assert.match(await connectStatus(proxyUrl, "allowed.test:22"), / 403 /);
    assert.match(await connectStatus(proxyUrl, "allowed.test"), / 400 /);
  });

  it("closes all sockets on stop", async () => {
    await proxy.stop();
    assert.equal(proxy.openSocketCount, 0);
    proxyUrl = await proxy.start();
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DiscoveryError } from "../src/modules/discovery/discovery.errors.js";
import { resolveAllowedAddresses, ResolutionError } from "../src/modules/discovery/security/dns-guard.js";
import {
  classifyIpAddress,
  embeddedIpv4,
  NO_PRIVATE_NETWORK_EXCEPTIONS,
  parsePrivateNetworkExceptions
} from "../src/modules/discovery/security/ip-policy.js";
import {
  isHostAuthorised,
  parseDomainRule,
  validateDiscoveryUrl,
  type NetworkPolicy
} from "../src/modules/discovery/security/network-policy.js";

const policy: NetworkPolicy = {
  allowedDomains: ["example.com", "*.example.org"].map(parseDomainRule),
  allowedPorts: new Set([80, 443]),
  privateNetworkExceptions: NO_PRIVATE_NETWORK_EXCEPTIONS,
  allowThirdPartySubresources: false
};

function expectCode(fn: () => unknown, code: string): void {
  assert.throws(fn, (error: unknown) => error instanceof DiscoveryError && error.code === code);
}

describe("IP classification", () => {
  const blocked = [
    "127.0.0.1", "127.255.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1",
    "169.254.169.254", "100.64.0.1", "100.100.100.200", "0.0.0.0", "224.0.0.1", "255.255.255.255",
    "198.18.0.1", "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "fd00:ec2::254", "ff02::1",
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:169.254.169.254", "64:ff9b::a9fe:a9fe", "2002:a9fe:a9fe::1",
    "[::1]", "fe80::1%eth0"
  ];
  for (const address of blocked) {
    it(`blocks ${address}`, () => assert.equal(classifyIpAddress(address).allowed, false));
  }

  const allowed = ["93.184.216.34", "8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "::ffff:8.8.8.8", "172.32.0.1"];
  for (const address of allowed) {
    it(`allows public ${address}`, () => assert.equal(classifyIpAddress(address).allowed, true));
  }

  it("rejects non-IP input", () => assert.equal(classifyIpAddress("example.com").reason, "invalid_ip"));

  it("extracts embedded IPv4 from mapped, NAT64 and 6to4 forms", () => {
    assert.equal(embeddedIpv4("::ffff:10.0.0.1"), "10.0.0.1");
    assert.equal(embeddedIpv4("64:ff9b::0a00:0001"), "10.0.0.1");
    assert.equal(embeddedIpv4("2002:0a00:0001::"), "10.0.0.1");
    assert.equal(embeddedIpv4("2606:4700::1"), null);
  });

  it("honours explicit private exceptions but never for metadata/link-local", () => {
    const exceptions = parsePrivateNetworkExceptions(["127.0.0.1/32"]);
    assert.equal(classifyIpAddress("127.0.0.1", exceptions).allowed, true);
    assert.equal(classifyIpAddress("::ffff:127.0.0.1", exceptions).allowed, true);
    assert.equal(classifyIpAddress("127.0.0.2", exceptions).allowed, false);
    assert.equal(classifyIpAddress("169.254.169.254", exceptions).allowed, false);
    assert.throws(() => parsePrivateNetworkExceptions(["169.254.0.0/16"]));
    assert.throws(() => parsePrivateNetworkExceptions(["not-an-ip"]));
    assert.throws(() => parsePrivateNetworkExceptions(["10.0.0.0/33"]));
  });
});

describe("Domain rules", () => {
  it("matches exact hosts and wildcard sub-domains only", () => {
    const rules = policy.allowedDomains;
    assert.equal(isHostAuthorised("example.com", rules), true);
    assert.equal(isHostAuthorised("EXAMPLE.com.", rules), true);
    assert.equal(isHostAuthorised("www.example.com", rules), false);
    assert.equal(isHostAuthorised("app.example.org", rules), true);
    assert.equal(isHostAuthorised("a.b.example.org", rules), true);
    assert.equal(isHostAuthorised("example.org", rules), false);
    assert.equal(isHostAuthorised("evilexample.org", rules), false);
    assert.equal(isHostAuthorised("example.com.evil.net", rules), false);
  });

  it("rejects malformed or overly broad rules", () => {
    for (const bad of ["*", "*.com", "https://example.com", "exa mple.com", "example.com/path", "*.10.0.0.1", ""]) {
      assert.throws(() => parseDomainRule(bad), `expected "${bad}" to be rejected`);
    }
  });
});

describe("Discovery URL validation", () => {
  it("accepts authorised http(s) URLs and strips fragments", () => {
    assert.equal(validateDiscoveryUrl("https://example.com/app#x", policy).href, "https://example.com/app");
    assert.equal(validateDiscoveryUrl("  http://app.example.org/ ", policy).hostname, "app.example.org");
  });

  it("rejects malformed URLs", () => {
    expectCode(() => validateDiscoveryUrl("not a url", policy), "INVALID_URL");
    expectCode(() => validateDiscoveryUrl("http://", policy), "INVALID_URL");
    expectCode(() => validateDiscoveryUrl("", policy), "INVALID_URL");
    expectCode(() => validateDiscoveryUrl(`https://example.com/${"a".repeat(3000)}`, policy), "INVALID_URL");
    expectCode(() => validateDiscoveryUrl("https://exa\tmple.com/", policy), "INVALID_URL");
  });

  it("rejects non-HTTP protocols", () => {
    for (const url of ["ftp://example.com/", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "ws://example.com/"]) {
      expectCode(() => validateDiscoveryUrl(url, policy), "INVALID_URL");
    }
  });

  it("rejects embedded credentials", () => {
    expectCode(() => validateDiscoveryUrl("https://user:pass@example.com/", policy), "INVALID_URL");
    expectCode(() => validateDiscoveryUrl("https://user@example.com/", policy), "INVALID_URL");
  });

  it("rejects disallowed ports", () => {
    expectCode(() => validateDiscoveryUrl("https://example.com:8443/", policy), "INVALID_URL");
  });

  it("rejects unauthorised domains", () => {
    expectCode(() => validateDiscoveryUrl("https://google.com/", policy), "DOMAIN_NOT_AUTHORISED");
    expectCode(() => validateDiscoveryUrl("https://example.com.evil.net/", policy), "DOMAIN_NOT_AUTHORISED");
    const empty = { ...policy, allowedDomains: [] };
    assert.throws(
      () => validateDiscoveryUrl("https://example.com/", empty),
      (e: unknown) => e instanceof DiscoveryError && /DISCOVERY_ALLOWED_DOMAINS/.test(e.message)
    );
  });

  it("blocks private, loopback and metadata targets in every encoding", () => {
    for (const url of [
      "http://127.0.0.1/", "http://2130706433/", "http://0x7f000001/", "http://0177.0.0.1/", "http://127.1/",
      "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.1/", "http://0.0.0.0/", "http://localhost/", "http://api.localhost/",
      "http://metadata.google.internal/", "http://intranet/", "http://printer.local/"
    ]) {
      expectCode(() => validateDiscoveryUrl(url, policy), "DESTINATION_BLOCKED");
    }
  });
});

describe("DNS guard", () => {
  const exceptions = NO_PRIVATE_NETWORK_EXCEPTIONS;
  const resolverFor = (answers: string[]) => async () => answers;

  it("returns public addresses", async () => {
    assert.deepEqual(await resolveAllowedAddresses("example.com", exceptions, resolverFor(["93.184.216.34"])), ["93.184.216.34"]);
  });

  it("rejects when any resolved address is private (mixed answers)", async () => {
    await assert.rejects(
      resolveAllowedAddresses("example.com", exceptions, resolverFor(["93.184.216.34", "10.0.0.1"])),
      (e: unknown) => e instanceof ResolutionError && e.reason === "blocked_ip"
    );
  });

  it("rejects metadata answers", async () => {
    await assert.rejects(
      resolveAllowedAddresses("example.com", exceptions, resolverFor(["169.254.169.254"])),
      (e: unknown) => e instanceof ResolutionError && e.reason === "blocked_ip"
    );
  });

  it("reports DNS failures, empty answers and timeouts distinctly", async () => {
    await assert.rejects(
      resolveAllowedAddresses("example.com", exceptions, async () => { throw new Error("ENOTFOUND"); }),
      (e: unknown) => e instanceof ResolutionError && e.reason === "dns_failure"
    );
    await assert.rejects(
      resolveAllowedAddresses("example.com", exceptions, resolverFor([])),
      (e: unknown) => e instanceof ResolutionError && e.reason === "no_addresses"
    );
    await assert.rejects(
      resolveAllowedAddresses("example.com", exceptions, () => new Promise(() => undefined), 50),
      (e: unknown) => e instanceof ResolutionError && e.reason === "dns_timeout"
    );
  });
});

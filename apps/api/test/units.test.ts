import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CapacityError, Semaphore } from "../src/modules/discovery/browser/semaphore.js";
import { DiscoveryConfigError, loadDiscoveryConfig } from "../src/modules/discovery/discovery.config.js";
import { discoveryRequestSchema } from "../src/modules/discovery/discovery.schemas.js";
import { REDACTED, Sanitizer } from "../src/modules/discovery/extraction/sanitize.js";

describe("Sanitizer", () => {
  it("redacts common secret formats from text", () => {
    const s = new Sanitizer();
    const samples = [
      "key sk-abcdefghijklmnopqrstuvwxyz0123456789",
      "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      "aws AKIAABCDEFGHIJKLMNOP",
      "gh ghp_abcdefghijklmnopqrstuvwxyz0123",
      "groq gsk_abcdefghijklmnopqrstuvwxyz",
      "auth Bearer abcdefghijklmnop12345",
      "hash 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
    ];
    for (const sample of samples) assert.ok(s.text(sample).includes(REDACTED), sample);
    assert.equal(s.redactions, samples.length);
  });

  it("leaves ordinary text alone, strips control/bidi characters and truncates", () => {
    const s = new Sanitizer();
    assert.equal(s.text("  Create   new\n item  "), "Create new item");
    assert.equal(s.text("a\u202eb\u0000c"), "a b c");
    assert.equal(s.text("x".repeat(50), 10), `${"x".repeat(9)}…`);
    assert.equal(s.redactions, 0);
  });

  it("removes credentials and sensitive query values from URLs", () => {
    const s = new Sanitizer();
    assert.equal(s.url("https://u:p@a.com/x?token=abc&page=2&API_KEY=k"), "https://a.com/x?token=REDACTED&page=2&API_KEY=REDACTED");
    assert.equal(s.url("not a url"), null);
  });
});

describe("Semaphore", () => {
  it("limits concurrency and hands slots to waiters in order", async () => {
    const semaphore = new Semaphore(1, 1);
    const release1 = await semaphore.acquire(1000);
    const waiting = semaphore.acquire(1000);
    assert.equal(semaphore.queuedCount, 1);
    await assert.rejects(semaphore.acquire(1000), (e: unknown) => e instanceof CapacityError && e.reason === "queue_full");
    release1();
    release1(); // idempotent
    const release2 = await waiting;
    assert.equal(semaphore.activeCount, 1);
    release2();
    assert.equal(semaphore.activeCount, 0);
  });

  it("times out queued waiters", async () => {
    const semaphore = new Semaphore(1, 5);
    const release = await semaphore.acquire(1000);
    await assert.rejects(semaphore.acquire(20), (e: unknown) => e instanceof CapacityError && e.reason === "queue_timeout");
    assert.equal(semaphore.queuedCount, 0);
    release();
    assert.equal(semaphore.activeCount, 0);
  });
});

describe("Configuration", () => {
  it("uses secure defaults", () => {
    const config = loadDiscoveryConfig({});
    assert.equal(config.policy.allowedDomains.length, 0);
    assert.deepEqual([...config.policy.allowedPorts], [80, 443]);
    assert.equal(config.policy.privateNetworkExceptions.size, 0);
    assert.equal(config.policy.allowThirdPartySubresources, false);
    assert.equal(config.chromiumSandbox, true);
  });

  it("refuses private network exceptions in production", () => {
    assert.throws(
      () => loadDiscoveryConfig({ NODE_ENV: "production", DISCOVERY_PRIVATE_NETWORK_EXCEPTIONS: "127.0.0.1" }),
      DiscoveryConfigError
    );
  });

  it("rejects invalid values", () => {
    for (const env of [
      { DISCOVERY_ALLOWED_DOMAINS: "*" },
      { DISCOVERY_ALLOWED_PORTS: "0" },
      { DISCOVERY_MAX_CONCURRENT_SESSIONS: "abc" },
      { DISCOVERY_MAX_CONCURRENT_SESSIONS: "500" },
      { DISCOVERY_CHROMIUM_SANDBOX: "maybe" },
      { DISCOVERY_NAVIGATION_TIMEOUT_MS: "30000", DISCOVERY_SESSION_TIMEOUT_MS: "30000" }
    ]) {
      assert.throws(() => loadDiscoveryConfig(env), DiscoveryConfigError, JSON.stringify(env));
    }
  });
});

describe("Request schema", () => {
  it("accepts a url and rejects everything else", () => {
    assert.equal(discoveryRequestSchema.safeParse({ url: " https://a.com " }).data?.url, "https://a.com");
    assert.equal(discoveryRequestSchema.safeParse({}).success, false);
    assert.equal(discoveryRequestSchema.safeParse({ url: 42 }).success, false);
    assert.equal(discoveryRequestSchema.safeParse({ url: "" }).success, false);
    assert.equal(discoveryRequestSchema.safeParse({ url: "https://a.com", extra: 1 }).success, false);
    assert.equal(discoveryRequestSchema.safeParse(null).success, false);
  });
});

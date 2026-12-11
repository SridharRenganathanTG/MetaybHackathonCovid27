import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { DiscoveryError } from "../src/modules/discovery/discovery.errors.js";
import { startSyntheticSite, type SyntheticSite } from "./helpers/synthetic-site.js";
import { createTestResolver, startTestApi, testEnvironment, type TestApi } from "./helpers/test-env.js";

/** Browser manager lifecycle: capacity limits, timeouts, crashes and cleanup. */
describe("Browser lifecycle", { timeout: 180_000 }, () => {
  let site: SyntheticSite;
  let api: TestApi;

  before(async () => {
    site = await startSyntheticSite();
    api = await startTestApi(
      testEnvironment(site.port, {
        DISCOVERY_MAX_CONCURRENT_SESSIONS: "1",
        DISCOVERY_MAX_QUEUED_SESSIONS: "0",
        DISCOVERY_NAVIGATION_TIMEOUT_MS: "3000",
        DISCOVERY_SESSION_TIMEOUT_MS: "6000"
      }),
      createTestResolver()
    );
  });

  after(async () => {
    await api?.close();
    await site?.close();
  });

  const assertClean = () => {
    const stats = api.module.browserManager.stats;
    assert.equal(stats.activeSessions, 0, "no active sessions");
    assert.equal(stats.openContexts, 0, "no tracked contexts");
    assert.equal(api.module.browserManager.currentBrowser?.contexts().length ?? 0, 0, "no live contexts");
  };

  it("rejects excess concurrent sessions with RESOURCE_EXHAUSTED and Retry-After", async () => {
    const [first, second] = await Promise.all([
      api.discover({ url: `${site.origin}/slow` }),
      new Promise((resolve) => setTimeout(resolve, 200)).then(() => api.discover({ url: `${site.origin}/slow` }))
    ]);
    assert.equal(first.status, 200, first.text);
    assert.equal(second.status, 503, second.text);
    assert.equal(second.body.error.code, "RESOURCE_EXHAUSTED");
    assert.equal(second.headers.get("retry-after"), "10");
    assertClean();
  });

  it("enforces the session deadline on a page that hangs the renderer and still cleans up", async () => {
    const response = await api.discover({ url: `${site.origin}/busy-loop` });
    assert.equal(response.status, 504, response.text);
    assert.equal(response.body.error.code, "DISCOVERY_TIMEOUT");
    assert.ok(response.body.durationMs < 9_000, `deadline respected (${response.body.durationMs} ms)`);
    assertClean();
    const next = await api.discover({ url: `${site.origin}/rich` });
    assert.equal(next.status, 200, "manager recovers for the next session");
    assertClean();
  });

  it("reports a browser crash as BROWSER_FAILURE and relaunches for the next session", async () => {
    const pending = api.discover({ url: `${site.origin}/hang` });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const browser = api.module.browserManager.currentBrowser;
    assert.ok(browser, "browser should be running");
    await browser.close();
    const crashed = await pending;
    assert.equal(crashed.status, 503, crashed.text);
    assert.equal(crashed.body.error.code, "BROWSER_FAILURE");
    assertClean();

    const next = await api.discover({ url: `${site.origin}/rich` });
    assert.equal(next.status, 200, next.text);
    assert.notEqual(api.module.browserManager.currentBrowser, browser);
    assertClean();
  });

  it("closes the context when work throws", async () => {
    await assert.rejects(
      api.module.browserManager.withSession({ deadlineMs: 5_000 }, async (context) => {
        await context.newPage();
        throw new Error("boom");
      }),
      /boom/
    );
    assertClean();
  });

  it("shuts down the browser and refuses new sessions afterwards", async () => {
    await api.module.shutdown();
    assert.equal(api.module.browserManager.stats.browserConnected, false);
    await assert.rejects(
      api.module.browserManager.withSession({ deadlineMs: 1_000 }, async () => undefined),
      (e: unknown) => e instanceof DiscoveryError && e.code === "BROWSER_FAILURE"
    );
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_NAVIGATION_LIMITS } from "../src/modules/discovery/discovery.config.js";
import { Sanitizer } from "../src/modules/discovery/extraction/sanitize.js";
import { discoverNavigation, type ObservedAnchor } from "../src/modules/discovery/navigation/navigation-discovery.js";
import {
  isHashRoute,
  looksLikeDownload,
  looksStateChanging,
  normaliseNavigationUrl
} from "../src/modules/discovery/navigation/url-normaliser.js";

const BASE = "https://app.example.com/home";

function normalised(raw: string): string {
  const result = normaliseNavigationUrl(raw, BASE);
  assert.ok(result.ok, `expected ${raw} to normalise`);
  return result.url.href;
}

describe("URL normalisation", () => {
  it("resolves relative URLs against the page", () => {
    assert.equal(normalised("/settings"), "https://app.example.com/settings");
    assert.equal(normalised("../x"), "https://app.example.com/x");
    assert.equal(normalised("//app.example.com/y"), "https://app.example.com/y");
  });

  it("lower-cases hosts, removes default ports and trailing dots", () => {
    assert.equal(normalised("HTTPS://APP.Example.COM.:443/A"), "https://app.example.com/A");
  });

  it("drops plain fragments but keeps hash routes", () => {
    assert.equal(normalised("/docs#section-2"), "https://app.example.com/docs");
    assert.equal(normalised("/#/settings/profile"), "https://app.example.com/#/settings/profile");
    assert.equal(normalised("/#!/legacy"), "https://app.example.com/#!/legacy");
    assert.equal(isHashRoute("#top"), false);
  });

  it("removes tracking parameters and sorts the rest", () => {
    assert.equal(normalised("/r?b=2&utm_source=x&a=1&gclid=abc"), "https://app.example.com/r?a=1&b=2");
    assert.equal(normalised("/r?utm_medium=email"), "https://app.example.com/r");
  });

  it("collapses duplicate slashes in the path", () => {
    assert.equal(normalised("/a//b///c"), "https://app.example.com/a/b/c");
  });

  it("rejects non-navigable schemes and credentials", () => {
    for (const [raw, scheme] of [["mailto:a@b.c", "mailto"], ["tel:123", "tel"], ["javascript:void(0)", "javascript"], ["data:text/html,x", "data"]] as const) {
      const result = normaliseNavigationUrl(raw, BASE);
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.scheme, scheme);
    }
    const creds = normaliseNavigationUrl("https://u:p@app.example.com/", BASE);
    assert.equal(creds.ok, false);
  });

  it("flags state-changing and download links", () => {
    assert.equal(looksStateChanging(new URL("https://a.com/logout"), "Bye"), true);
    assert.equal(looksStateChanging(new URL("https://a.com/users/7/delete"), ""), true);
    assert.equal(looksStateChanging(new URL("https://a.com/x"), "Sign out"), true);
    assert.equal(looksStateChanging(new URL("https://a.com/%E0%A4%A"), "ok"), false);
    assert.equal(looksStateChanging(new URL("https://a.com/reports"), "Reports"), false);
    assert.equal(looksLikeDownload(new URL("https://a.com/files/report.PDF")), true);
  });
});

describe("Navigation discovery", () => {
  const anchor = (href: string | null, overrides: Partial<ObservedAnchor> = {}): ObservedAnchor => ({
    observationId: `obs_${Math.random().toString(36).slice(2)}`,
    href,
    label: "Link",
    visible: true,
    inNavigation: false,
    download: false,
    ...overrides
  });

  const run = (anchors: ObservedAnchor[], limits = DEFAULT_NAVIGATION_LIMITS) =>
    discoverNavigation({
      anchors,
      pageUrl: BASE,
      isInternal: (url) => url.hostname === "app.example.com",
      sanitizer: new Sanitizer(),
      observedAt: "2026-01-01T00:00:00.000Z",
      limits
    });

  it("deduplicates equivalent targets and merges labels and sources", () => {
    const a = anchor("https://app.example.com/reports?b=2&a=1", { label: "Reports" });
    const b = anchor("/reports?a=1&b=2&utm_source=mail", { label: "All reports" });
    const c = anchor("/reports?a=1&b=2#chart", { label: "Reports" });
    const result = run([a, b, c]);
    assert.equal(result.targets.length, 1);
    const [target] = result.targets;
    assert.equal(target!.url, "https://app.example.com/reports?a=1&b=2");
    assert.equal(target!.occurrences, 3);
    assert.deepEqual(target!.labels, ["Reports", "All reports"]);
    assert.equal(target!.sourceObservationIds.length, 3);
    assert.equal(result.targetIdByObservation.get(a.observationId!), target!.targetId);
  });

  it("separates external links and never treats them as targets", () => {
    const result = run([anchor("https://other.example.net/docs"), anchor("/settings")]);
    assert.equal(result.targets.length, 1);
    assert.equal(result.externalLinks.length, 1);
    assert.equal(result.externalLinks[0]!.host, "other.example.net");
  });

  it("excludes the current page, counts skipped schemes, and orders menu links first", () => {
    const result = run([
      anchor("/home#top"),
      anchor("mailto:x@y.z"),
      anchor("/plain"),
      anchor("/menu", { inNavigation: true }),
      anchor(null)
    ]);
    assert.deepEqual(result.targets.map((t) => new URL(t.url).pathname), ["/menu", "/plain"]);
    assert.deepEqual(result.skippedSchemes, { mailto: 1 });
  });

  it("marks state-changing targets and redacts sensitive parameters", () => {
    const result = run([anchor("/logout", { label: "Log out" }), anchor("/reset?token=abc123&x=1")]);
    const logout = result.targets.find((t) => t.url.endsWith("/logout"));
    assert.equal(logout?.potentiallyStateChanging, true);
    assert.ok(result.targets.some((t) => t.url === "https://app.example.com/reset?token=REDACTED&x=1"));
  });

  it("enforces target limits", () => {
    const anchors = Array.from({ length: 20 }, (_, i) => anchor(`/p/${i}`));
    const result = run(anchors, { ...DEFAULT_NAVIGATION_LIMITS, maxTargets: 5 });
    assert.equal(result.targets.length, 5);
    assert.equal(result.targetsTruncated, true);
  });
});

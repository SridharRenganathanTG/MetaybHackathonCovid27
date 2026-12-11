import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { startSyntheticSite, type SyntheticSite } from "./helpers/synthetic-site.js";
import { createTestResolver, startTestApi, testEnvironment, type TestApi } from "./helpers/test-env.js";

/**
 * End-to-end tests: real HTTP API -> real Chromium -> egress proxy ->
 * controlled synthetic site. No mocked browser and no mocked results.
 */

function assertErrorEnvelope(body: any, code: string): void {
  assert.equal(body.success, false);
  assert.equal(body.error.code, code, JSON.stringify(body));
  assert.equal(typeof body.error.message, "string");
  const text = JSON.stringify(body);
  assert.doesNotMatch(text, /\bat .+\.(ts|js):\d+/, "response must not contain stack frames");
  assert.doesNotMatch(text, /node_modules|playwright|Error:/i, "response must not leak internals");
}

describe("Discovery API (integration)", { timeout: 240_000 }, () => {
  let site: SyntheticSite;
  let api: TestApi;
  const url = (path: string) => `${site.origin}${path}`;

  before(async () => {
    site = await startSyntheticSite();
    api = await startTestApi(testEnvironment(site.port), createTestResolver());
  });

  after(async () => {
    await api?.close();
    await site?.close();
  });

  describe("extraction", () => {
    let data: any;
    let raw: string;

    before(async () => {
      const response = await api.discover({ url: url("/rich") });
      assert.equal(response.status, 200, response.text);
      data = response.body.data;
      raw = response.text;
    });

    it("returns the session envelope", () => {
      assert.match(data.sessionId, /^[0-9a-f-]{36}$/);
      assert.equal(data.status, "completed");
      assert.equal(data.productUrl, url("/rich"));
      assert.ok(data.durationMs > 0);
      assert.ok(Date.parse(data.startedAt) <= Date.parse(data.completedAt));
    });

    it("extracts page information", () => {
      assert.equal(data.page.title, "Synthetic Workspace");
      assert.equal(data.page.metaDescription, "A synthetic workspace used for discovery tests.");
      assert.equal(data.page.language, "en");
      assert.equal(data.page.httpStatus, 200);
      assert.deepEqual(data.page.headings.map((h: any) => [h.level, h.accessibleName]), [
        [1, "Workspace overview"],
        [2, "Recent activity"]
      ]);
      assert.ok(data.page.ariaRoles.navigation >= 1);
      assert.ok(data.page.ariaRoles.button >= 3);
    });

    it("extracts navigation menus and normalised, de-duplicated targets", () => {
      const menu = data.navigation.menus.find((m: any) => m.accessibleName === "Primary");
      assert.ok(menu);
      assert.deepEqual(menu.items.map((i: any) => i.label), ["Dashboard", "Reports", "Settings", "Log out"]);

      const targets = new Map<string, any>(data.navigation.targets.map((t: any) => [new URL(t.url).pathname + new URL(t.url).search, t]));
      assert.equal(targets.get("/dashboard").occurrences, 2);
      assert.equal(targets.get("/reports?a=1&b=2").occurrences, 2);
      assert.equal(targets.get("/dashboard").inNavigationMenu, true);
      assert.equal(targets.get("/logout").potentiallyStateChanging, true);
      assert.equal(targets.get("/files/manual.pdf").likelyDownload, true);
      assert.ok(!targets.has("/rich"), "current page is not a target");
      assert.deepEqual(data.navigation.externalLinks.map((l: any) => l.host), ["external.example"]);
    });

    it("never contacts external links", () => {
      assert.ok(!site.requests.some((r) => r.host.includes("external.example")));
    });

    it("extracts buttons, inputs, selects, tabs, tables and dialogs", () => {
      const ie = data.interactiveElements;
      const buttonNames = ie.buttons.map((b: any) => b.accessibleName);
      for (const name of ["Create item", "Close panel", "Custom action", "Search", "Save profile", ]) {
        assert.ok(buttonNames.includes(name), `missing button ${name}: ${buttonNames}`);
      }
      const email = ie.inputs.find((i: any) => i.nameAttribute === "email");
      assert.equal(email.accessibleName, "Email address");
      assert.equal(email.inputType, "email");
      assert.equal(email.required, true);
      const bio = ie.inputs.find((i: any) => i.nameAttribute === "bio");
      assert.equal(bio.inputType, "textarea");
      assert.ok(ie.inputs.some((i: any) => i.inputType === "checkbox" && i.accessibleName === "Accept terms"));

      const country = ie.selects.find((s: any) => s.nameAttribute === "country");
      assert.deepEqual(country.options, [
        { label: "Norway", disabled: false },
        { label: "Sweden", disabled: false },
        { label: "Mars", disabled: true }
      ]);

      assert.equal(ie.tabLists.length, 1);
      assert.equal(ie.tabLists[0].tabObservationIds.length, 2);
      assert.deepEqual(ie.tabs.map((t: any) => [t.accessibleName, t.selected]), [["Overview", true], ["Details", false]]);

      assert.equal(data.page.tables[0].accessibleName, "Members");
      assert.deepEqual(data.page.tables[0].columns, ["Name", "Role", "Status"]);
      assert.equal(data.page.tables[0].rowCount, 3);

      const dialogs = data.page.dialogs;
      assert.ok(dialogs.some((d: any) => d.tagName === "dialog" && d.open === false));
      assert.ok(dialogs.some((d: any) => d.accessibleName === "Help" && d.modal === true));
    });

    it("links forms to their fields and buttons", () => {
      const profile = data.forms.find((f: any) => f.action?.endsWith("/profile"));
      assert.equal(profile.method, "post");
      assert.equal(profile.actionIsInternal, true);
      assert.equal(profile.fieldObservationIds.length, 4);
      assert.equal(profile.submitButtonObservationIds.length, 1);
      const search = data.forms.find((f: any) => f.accessibleName === "Search");
      assert.equal(search.method, "get");
    });

    it("produces ranked locator candidates", () => {
      const create = data.interactiveElements.buttons.find((b: any) => b.accessibleName === "Create item");
      const [first] = create.locatorCandidates;
      assert.equal(first.strategy, "testId");
      assert.equal(first.selector, '[data-testid="create-item"]');
      assert.equal(first.unique, true);
      assert.equal(first.stability, "high");
      const role = create.locatorCandidates.find((c: any) => c.strategy === "role");
      assert.equal(role.playwright, 'page.getByRole("button", { name: "Create item", exact: true })');
      const email = data.interactiveElements.inputs.find((i: any) => i.nameAttribute === "email");
      assert.ok(email.locatorCandidates.some((c: any) => c.strategy === "label" && c.value === "Email address"));
      assert.ok(email.locatorCandidates.some((c: any) => c.selector === 'input[name="email"]'));
    });

    it("attaches evidence to every observation", () => {
      const ids = new Set<string>();
      for (const record of data.evidence.observations) {
        assert.match(record.observationId, /^obs_[0-9a-f-]{36}$/);
        assert.equal(record.sourceUrl, url("/rich"));
        assert.ok(!Number.isNaN(Date.parse(record.observedAt)));
        ids.add(record.observationId);
      }
      assert.equal(ids.size, data.evidence.observations.length, "observation ids are unique");
      for (const link of data.interactiveElements.links) {
        assert.ok(ids.has(link.observationId));
        assert.equal(link.elementType, "link");
        assert.ok(Array.isArray(link.locatorCandidates));
      }
      assert.match(data.evidence.pageCapture.contentDigest, /^sha256:[0-9a-f]{64}$/);
      assert.match(data.evidence.pageCapture.browser.version, /\d+\./);
    });

    it("never extracts field values, hidden inputs or script links", () => {
      assert.doesNotMatch(raw, /prefilled-search-value|textarea-default-content|csrf-token-value-123/);
      assert.doesNotMatch(raw, /"csrf"/);
      for (const select of data.interactiveElements.selects) {
        for (const option of select.options) assert.deepEqual(Object.keys(option).sort(), ["disabled", "label"]);
      }
      assert.ok(!data.navigation.targets.some((t: any) => t.url.startsWith("javascript:")));
    });
  });

  it("supports script-rendered content, hash routes and open shadow DOM", async () => {
    const { status, body } = await api.discover({ url: url("/spa") });
    assert.equal(status, 200, JSON.stringify(body));
    const data = body.data;
    assert.equal(data.page.title, "Synthetic SPA");
    assert.equal(data.page.headings[0].accessibleName, "Rendered by script");
    const routes = data.navigation.targets.map((t: any) => new URL(t.url).hash);
    assert.ok(routes.includes("#/home") && routes.includes("#/settings"), routes.join(","));
    const shadowButton = data.interactiveElements.buttons.find((b: any) => b.accessibleName === "Shadow action");
    assert.equal(shadowButton.inShadowDom, true);
    const shadowInput = data.interactiveElements.inputs.find((i: any) => i.nameAttribute === "widget-name");
    assert.equal(shadowInput.accessibleName, "Widget name");
  });

  it("flags sign-in walls without reading or submitting credentials", async () => {
    const before = site.requests.length;
    const { status, body, text } = await api.discover({ url: url("/login") });
    assert.equal(status, 200);
    assert.equal(body.data.status, "partial");
    assert.ok(body.data.warnings.some((w: any) => w.code === "AUTHENTICATION_REQUIRED"));
    const password = body.data.interactiveElements.inputs.find((i: any) => i.inputType === "password");
    assert.equal(password.sensitive, true);
    assert.equal(body.data.forms[0].containsSensitiveFields, true);
    assert.doesNotMatch(text, /hunter2/);
    assert.ok(!site.requests.slice(before).some((r) => r.path.startsWith("/session")), "form must not be submitted");
  });

  it("redacts secrets rendered as text or embedded in links", async () => {
    const { status, body, text } = await api.discover({ url: url("/secrets") });
    assert.equal(status, 200);
    assert.doesNotMatch(text, /sk-abcdefghijklmnopqrstuvwxyz|eyJhbGciOiJIUzI1NiJ9\.eyJ|abc123secretvalue/);
    assert.ok(body.data.navigation.targets.some((t: any) => t.url.includes("token=REDACTED")));
    assert.ok(body.data.warnings.some((w: any) => w.code === "CONTENT_REDACTED"));
  });

  it("withstands hostile pages: blocks SSRF subresources, escapes, popups and tampering", async () => {
    const { status, body } = await api.discover({ url: url("/hostile") });
    assert.equal(status, 200, JSON.stringify(body));
    const data = body.data;
    assert.equal(data.page.title, "Hostile page");
    assert.equal(data.page.headings[0].accessibleName, "Hostile", "isolated world is unaffected by prototype tampering");
    const codes = data.warnings.map((w: any) => w.code);
    // window.open without a user gesture is stopped by Chromium's own popup blocker, so
    // POPUP_BLOCKED is not required here; the popup must simply never reach other.test.
    for (const code of ["REQUESTS_BLOCKED", "NAVIGATION_BLOCKED", "DIALOG_DISMISSED"]) {
      assert.ok(codes.includes(code), codes.join(","));
    }
    assert.equal(data.page.finalUrl, url("/hostile"), "blocked script navigation must not replace the page");
    assert.ok(!site.requests.some((r) => r.path.startsWith("/secret-")), "no blocked subresource may reach a server");
    assert.ok(!site.requests.some((r) => r.host.startsWith("other.test")), "no request may reach an unauthorised host");
  });

  it("follows authorised redirects and records the chain", async () => {
    const { status, body } = await api.discover({ url: url("/redirect/allowed") });
    assert.equal(status, 200);
    assert.deepEqual(body.data.page.redirectChain, [url("/redirect/allowed")]);
    assert.equal(body.data.page.finalUrl, url("/rich"));
  });

  it("enforces truncation limits with a warning", async () => {
    const { status, body } = await api.discover({ url: url("/many-links") });
    assert.equal(status, 200);
    assert.equal(body.data.interactiveElements.links.length, 300);
    assert.equal(body.data.navigation.targets.length, 300);
    assert.ok(body.data.warnings.some((w: any) => w.code === "EXTRACTION_LIMIT_REACHED"));
  });

  describe("error handling", () => {
    const cases: Array<[string, unknown, number, string]> = [
      ["missing url", {}, 400, "INVALID_REQUEST"],
      ["non-string url", { url: 5 }, 400, "INVALID_REQUEST"],
      ["unknown property", { url: "https://allowed.test/", force: true }, 400, "INVALID_REQUEST"],
      ["malformed url", { url: "http//allowed" }, 400, "INVALID_URL"],
      ["unsupported protocol", { url: "file:///etc/passwd" }, 400, "INVALID_URL"],
      ["embedded credentials", { url: "http://admin:secret@allowed.test/" }, 400, "INVALID_URL"],
      ["unauthorised domain", { url: "https://example.com/" }, 403, "DOMAIN_NOT_AUTHORISED"],
      ["metadata IP", { url: "http://169.254.169.254/latest/meta-data/" }, 403, "DESTINATION_BLOCKED"],
      ["loopback IP", { url: "http://127.0.0.2/" }, 403, "DESTINATION_BLOCKED"],
      ["localhost", { url: "http://localhost/" }, 403, "DOMAIN_NOT_AUTHORISED"]
    ];
    for (const [name, body, status, code] of cases) {
      it(`rejects ${name}`, async () => {
        const response = await api.discover(body);
        assert.equal(response.status, status, response.text);
        assertErrorEnvelope(response.body, code);
      });
    }

    it("rejects malformed JSON", async () => {
      const response = await api.postRaw("{not json");
      assert.equal(response.status, 400);
      assertErrorEnvelope(response.body, "INVALID_JSON");
    });

    const siteCases: Array<[string, string, number, string]> = [
      ["unauthorised redirect", "/redirect/unauthorised", 403, "REDIRECT_NOT_AUTHORISED"],
      ["redirect to metadata IP", "/redirect/metadata", 403, "DESTINATION_BLOCKED"],
      ["redirect to authorised name resolving to a private IP", "/redirect/internal", 403, "DESTINATION_BLOCKED"],
      ["authentication required (401)", "/status/401", 422, "AUTHENTICATION_REQUIRED"],
      ["access restricted (403)", "/status/403", 422, "ACCESS_RESTRICTED"],
      ["CAPTCHA challenge", "/captcha", 422, "ACCESS_RESTRICTED"],
      ["not found", "/status/404", 502, "TARGET_HTTP_ERROR"],
      ["server error", "/status/500", 502, "TARGET_HTTP_ERROR"],
      ["empty page", "/empty", 422, "EMPTY_PAGE"],
      ["navigation timeout", "/hang", 504, "NAVIGATION_TIMEOUT"]
    ];
    for (const [name, path, status, code] of siteCases) {
      it(`reports ${name}`, async () => {
        const response = await api.discover({ url: url(path) });
        assert.equal(response.status, status, response.text);
        assertErrorEnvelope(response.body, code);
        assert.match(response.body.sessionId, /^[0-9a-f-]{36}$/);
        assert.equal(typeof response.body.durationMs, "number");
      });
    }

    it("treats 401 pages with content as partial results", async () => {
      const response = await api.discover({ url: url("/status/401-content") });
      assert.equal(response.status, 200);
      assert.equal(response.body.data.status, "partial");
      assert.ok(response.body.data.warnings.some((w: any) => w.code === "AUTHENTICATION_REQUIRED"));
    });

    it("reports unreachable sites (DNS failure and refused connection)", async () => {
      const dns = await api.discover({ url: `http://missing.allowed.test:${site.port}/` });
      assert.equal(dns.status, 502);
      assertErrorEnvelope(dns.body, "TARGET_UNREACHABLE");
      const refused = await api.discover({ url: "http://allowed.test/" }); // port 80: nothing listening
      assert.equal(refused.status, 502, refused.text);
      assertErrorEnvelope(refused.body, "TARGET_UNREACHABLE");
    });

    it("blocks hosts resolving to private addresses, including after a DNS rebind", async () => {
      const internal = await api.discover({ url: `http://internal.allowed.test:${site.port}/` });
      assertErrorEnvelope(internal.body, "DESTINATION_BLOCKED");
      const rebind = await api.discover({ url: `http://rebind.allowed.test:${site.port}/rich` });
      assert.equal(rebind.status, 403, rebind.text);
      assertErrorEnvelope(rebind.body, "DESTINATION_BLOCKED");
    });
  });

  it("leaves no browser contexts or sessions behind", () => {
    const stats = api.module.browserManager.stats;
    assert.equal(stats.activeSessions, 0);
    assert.equal(stats.openContexts, 0);
    assert.equal(api.module.browserManager.currentBrowser?.contexts().length ?? 0, 0);
  });
});

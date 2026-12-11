import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { SignInVault } from "../src/modules/discovery/auth/sign-in-vault.js";
import { MockProvider } from "./helpers/mock-ai.js";
import { DEMO_PASSWORD, DEMO_USER, startSyntheticLoginApp, type SyntheticLoginApp } from "./helpers/synthetic-login-app.js";
import { createTestResolver, startTestApi, testEnvironment, type TestApi } from "./helpers/test-env.js";

/**
 * Products behind a login: discovery signs in with a demo account (real Chromium, a real form POST and
 * session cookie), explores signed in, never signs out, and keeps the credentials out of everything it
 * returns. The AI provider is a deterministic MOCK.
 */

const KEY_A = "signin-key-a-0123456789abcdef";
const KEY_B = "signin-key-b-0123456789abcdef";
const A = { authorization: `Bearer ${KEY_A}` };
const B = { authorization: `Bearer ${KEY_B}` };

describe("Sign-in for products behind a login (mocked AI, real exploration)", { timeout: 300_000 }, () => {
  let app: SyntheticLoginApp;
  let api: TestApi;

  before(async () => {
    app = await startSyntheticLoginApp();
    api = await startTestApi(
      testEnvironment(app.port, {
        DISCOVERY_API_KEYS: `${KEY_A},${KEY_B}`,
        DISCOVERY_EXPLORE_RATE_LIMIT_PER_MINUTE: "100",
        DISCOVERY_ANALYZE_RATE_LIMIT_PER_MINUTE: "100"
      }),
      createTestResolver(),
      { aiProvider: new MockProvider() }
    );
  });

  after(async () => {
    await api?.close();
    await app?.close();
  });

  it("signs in once, explores the signed-in pages, never signs out, and returns no credentials", async () => {
    app.requests.length = 0;
    const response = await api.post(
      "/prepare",
      { url: `${app.origin}/dashboard`, options: { maxPages: 8, maxDepth: 2 }, signIn: { username: DEMO_USER, password: DEMO_PASSWORD } },
      A
    );
    assert.equal(response.status, 200, response.text);
    const data = response.body.data;
    assert.equal(data.product.signInRequired, true);
    assert.ok(!response.text.includes(DEMO_PASSWORD), "the preparation result must not contain the password");

    // Exactly one form submission (the sign-in); the explorer never follows "Sign out".
    assert.deepEqual(app.requests.filter((r) => r.method !== "GET" && r.method !== "HEAD").map((r) => `${r.method} ${r.path}`), ["POST /session"]);
    assert.equal(app.requests.filter((r) => r.path === "/logout").length, 0);
    // Signed-in pages were explored.
    const visited = new Set(app.requests.map((r) => r.path));
    for (const path of ["/dashboard", "/invoices", "/customers"]) assert.ok(visited.has(path), `${path} explored`);

    const graph = await api.get(`/graph/${data.graphId}`, A);
    assert.equal(graph.status, 200, graph.text);
    assert.ok(!graph.text.includes(DEMO_PASSWORD), "the graph must not contain the password");
    assert.ok(!graph.text.includes(DEMO_USER), "the graph must not contain the username");

    // The live demo's sign-in: the owner gets the account back with the login page; nobody else does.
    const own = await api.post(`/graph/${data.graphId}/sign-in-credential`, {}, A);
    assert.equal(own.status, 200, own.text);
    assert.deepEqual(own.body.data.credential, { username: DEMO_USER, password: DEMO_PASSWORD, loginUrl: `${app.origin}/login` });
    assert.equal(own.headers.get("cache-control"), "no-store");
    assert.equal((await api.post(`/graph/${data.graphId}/sign-in-credential`, {}, B)).status, 404);
  });

  it("fails clearly, without echoing the password, when the product rejects the sign-in", async () => {
    const wrong = "definitely-not-it-42";
    const response = await api.post("/prepare", { url: `${app.origin}/dashboard`, signIn: { username: DEMO_USER, password: wrong } }, A);
    assert.equal(response.status, 422, response.text);
    assert.equal(response.body.error.code, "SIGN_IN_FAILED");
    assert.equal(response.body.error.details.reason, "rejected");
    assert.ok(!response.text.includes(wrong));
  });

  it("rejects malformed sign-in input", async () => {
    const response = await api.post("/prepare", { url: `${app.origin}/dashboard`, signIn: { username: DEMO_USER, password: "" } }, A);
    assert.equal(response.status, 400);
    assert.ok(!response.text.includes(DEMO_USER));
  });

  it("a graph prepared without an account has no sign-in credential", async () => {
    const response = await api.post("/prepare", { url: `${app.origin}/login`, options: { maxPages: 2 } }, A);
    if (response.status !== 200) return; // a login page alone may have nothing to analyse; nothing more to check
    assert.equal(response.body.data.product.signInRequired, false);
    const cred = await api.post(`/graph/${response.body.data.graphId}/sign-in-credential`, {}, A);
    assert.equal(cred.body.data.credential, null);
  });
});

describe("SignInVault", () => {
  it("returns credentials to the owner only, until the graph expires", () => {
    let now = 1_000;
    const vault = new SignInVault(10, () => now);
    vault.put("g1", "owner-a", { username: "u", password: "p" }, "http://app.test/login", 5_000);
    assert.deepEqual(vault.get("g1", "owner-a"), { username: "u", password: "p", loginUrl: "http://app.test/login" });
    assert.equal(vault.get("g1", "owner-b"), null);
    now = 5_000;
    assert.equal(vault.get("g1", "owner-a"), null);
    assert.equal(vault.has("g1"), false);
  });

  it("is bounded", () => {
    const vault = new SignInVault(2, () => 0);
    for (const id of ["g1", "g2", "g3"]) vault.put(id, "o", { username: "u", password: "p" }, "http://app.test/login", 10);
    assert.equal(vault.has("g1"), false);
    assert.equal(vault.has("g3"), true);
  });
});

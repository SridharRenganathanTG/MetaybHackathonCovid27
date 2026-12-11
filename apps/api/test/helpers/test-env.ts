import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { apiErrorHandler } from "../../src/middleware/error-handler.js";
import { createDiscoveryModule, loadDiscoveryConfig, type DiscoveryModule } from "../../src/modules/discovery/index.js";
import type { HostResolver } from "../../src/modules/discovery/security/dns-guard.js";
import type { AiProvider } from "../../src/modules/discovery/intelligence/ai/ai-provider.js";

/**
 * Fake DNS for tests. Unknown names fail, so tests can never reach the real
 * internet even if a page references an external host.
 */
export function createTestResolver(): HostResolver & { calls: string[] } {
  const calls: string[] = [];
  const rebindCounts = new Map<string, number>();
  const resolver = (async (hostname: string) => {
    calls.push(hostname);
    if (hostname === "rebind.allowed.test") {
      const count = (rebindCounts.get(hostname) ?? 0) + 1;
      rebindCounts.set(hostname, count);
      return count === 1 ? ["127.0.0.1"] : ["10.0.0.9"];
    }
    if (hostname === "allowed.test" || hostname === "app.allowed.test" || hostname === "other.test") return ["127.0.0.1"];
    if (hostname === "internal.test" || hostname === "internal.allowed.test") return ["10.0.0.5"];
    if (hostname === "mixed.allowed.test") return ["127.0.0.1", "10.0.0.1"];
    if (hostname === "metadata.test") return ["169.254.169.254"];
    throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: "ENOTFOUND" });
  }) as HostResolver & { calls: string[] };
  resolver.calls = calls;
  return resolver;
}

export function testEnvironment(sitePort: number, overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "test",
    DISCOVERY_ALLOWED_DOMAINS: "allowed.test,*.allowed.test",
    DISCOVERY_ALLOWED_PORTS: `80,443,${sitePort}`,
    // Only the loopback address of the synthetic site is exempt from SSRF blocking.
    DISCOVERY_PRIVATE_NETWORK_EXCEPTIONS: "127.0.0.1/32",
    DISCOVERY_MAX_CONCURRENT_SESSIONS: "3",
    DISCOVERY_MAX_QUEUED_SESSIONS: "10",
    DISCOVERY_NAVIGATION_TIMEOUT_MS: "4000",
    DISCOVERY_SESSION_TIMEOUT_MS: "12000",
    ...overrides
  };
}

export interface TestApi {
  module: DiscoveryModule;
  baseUrl: string;
  discover(body: unknown): Promise<{ status: number; headers: Headers; body: any; text: string }>;
  postRaw(body: string): Promise<{ status: number; body: any; text: string }>;
  explore(body: unknown, headers?: Record<string, string>): Promise<{ status: number; headers: Headers; body: any; text: string }>;
  analyze(body: unknown, headers?: Record<string, string>): Promise<{ status: number; headers: Headers; body: any; text: string }>;
  graph(body: unknown, headers?: Record<string, string>): Promise<{ status: number; headers: Headers; body: any; text: string }>;
  post(path: string, body: unknown, headers?: Record<string, string>): Promise<{ status: number; headers: Headers; body: any; text: string }>;
  get(path: string, headers?: Record<string, string>): Promise<{ status: number; headers: Headers; body: any; text: string }>;
  close(): Promise<void>;
}

export async function startTestApi(
  env: NodeJS.ProcessEnv,
  resolver: HostResolver,
  options: { aiProvider?: AiProvider | null } = {}
): Promise<TestApi> {
  const module = createDiscoveryModule(loadDiscoveryConfig(env), {
    resolver,
    ...(options.aiProvider !== undefined ? { aiProvider: options.aiProvider } : {})
  });
  const app = express();
  app.use(express.json());
  app.use("/api/v1/discovery", module.router);
  app.use(apiErrorHandler);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const postRaw = async (body: string) => {
    const response = await fetch(`${baseUrl}/api/v1/discovery`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: JSON.parse(text), text };
  };

  return {
    module,
    baseUrl,
    discover: (body: unknown) => postRaw(JSON.stringify(body)),
    postRaw,
    explore: (body: unknown, headers: Record<string, string> = {}) => post("/explore", body, headers),
    analyze: (body: unknown, headers: Record<string, string> = {}) => post("/analyze", body, headers),
    graph: (body: unknown, headers: Record<string, string> = {}) => post("/graph", body, headers),
    get: (path: string, headers: Record<string, string> = {}) => get(path, headers),
    post: (path: string, body: unknown, headers: Record<string, string> = {}) => post(path, body, headers),
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await module.shutdown();
    }
  };

  async function get(path: string, headers: Record<string, string>) {
    const response = await fetch(`${baseUrl}/api/v1/discovery${path}`, { headers });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: JSON.parse(text), text };
  }

  async function post(path: string, body: unknown, headers: Record<string, string>) {
      const response = await fetch(`${baseUrl}/api/v1/discovery${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body)
      });
      const text = await response.text();
      return { status: response.status, headers: response.headers, body: JSON.parse(text), text };
  }
}

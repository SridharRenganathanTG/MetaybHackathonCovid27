import { chromium, type Browser, type BrowserContext, type BrowserContextOptions } from "playwright";
import { DiscoveryError } from "../discovery.errors.js";
import type { EgressProxy } from "../security/egress-proxy.js";
import { CapacityError, Semaphore } from "./semaphore.js";

/**
 * Owns a single shared Chromium process and hands out one isolated browser
 * context per discovery session.
 *
 * Guarantees:
 *  - at most `maxConcurrentSessions` contexts exist at once; excess requests
 *    wait in a bounded queue and are then rejected with RESOURCE_EXHAUSTED;
 *  - every context is closed when its session ends, on success, error or
 *    timeout; if a context cannot be closed the browser process is killed;
 *  - all browser traffic is forced through the egress proxy (loopback
 *    included), with WebRTC prevented from sending non-proxied UDP;
 *  - the Chromium sandbox stays enabled and no web security feature is relaxed.
 */

export interface BrowserManagerOptions {
  egressProxy: EgressProxy;
  maxConcurrentSessions: number;
  maxQueuedSessions: number;
  queueTimeoutMs: number;
  launchTimeoutMs: number;
  contextCloseTimeoutMs: number;
  chromiumSandbox: boolean;
}

export interface SessionOptions {
  /** Hard upper bound for the whole session, including context creation. */
  deadlineMs: number;
  /**
   * Session-scoped authorisation: the context authenticates to the egress proxy with these credentials,
   * so the proxy applies that session's policy to every request of this context (and of no other).
   */
  proxyCredentials?: { username: string; password: string };
}

const CONTEXT_OPTIONS: BrowserContextOptions = {
  javaScriptEnabled: true,
  acceptDownloads: false,
  serviceWorkers: "block", // every request must be visible to the request guard
  bypassCSP: false,
  ignoreHTTPSErrors: false,
  permissions: [],
  viewport: { width: 1366, height: 900 },
  locale: "en-US",
  reducedMotion: "reduce",
  colorScheme: "light"
};

const LAUNCH_ARGS = [
  // Keep WebRTC from opening UDP sockets that would bypass the egress proxy.
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--webrtc-ip-handling-policy=disable_non_proxied_udp"
];

export class BrowserManager {
  private browser: Browser | null = null;
  private launching: Promise<Browser> | null = null;
  private shuttingDown = false;
  private readonly semaphore: Semaphore;
  private readonly contexts = new Set<BrowserContext>();

  constructor(private readonly options: BrowserManagerOptions) {
    this.semaphore = new Semaphore(options.maxConcurrentSessions, options.maxQueuedSessions);
  }

  get stats(): { activeSessions: number; queuedSessions: number; openContexts: number; browserConnected: boolean } {
    return {
      activeSessions: this.semaphore.activeCount,
      queuedSessions: this.semaphore.queuedCount,
      openContexts: this.contexts.size,
      browserConnected: this.browser?.isConnected() ?? false
    };
  }

  /**
   * Run `work` inside a fresh, isolated browser context. The context is always
   * closed before this promise settles.
   */
  async withSession<T>(options: SessionOptions, work: (context: BrowserContext) => Promise<T>): Promise<T> {
    if (this.shuttingDown) throw new DiscoveryError("BROWSER_FAILURE", { message: "The discovery browser is shutting down." });

    let release: () => void;
    try {
      release = await this.semaphore.acquire(Math.min(this.options.queueTimeoutMs, options.deadlineMs));
    } catch (error) {
      if (error instanceof CapacityError) {
        throw new DiscoveryError("RESOURCE_EXHAUSTED", {
          retryAfterSeconds: 10,
          details: { reason: error.reason }
        });
      }
      throw error;
    }

    let context: BrowserContext | null = null;
    let deadlineTimer: NodeJS.Timeout | undefined;
    try {
      const deadline = new Promise<never>((_, reject) => {
        deadlineTimer = setTimeout(() => reject(new DiscoveryError("DISCOVERY_TIMEOUT")), options.deadlineMs);
      });
      // Swallow late rejections from whichever branch loses the race.
      deadline.catch(() => undefined);

      const browser = await Promise.race([this.getBrowser(), deadline]);
      const pendingContext = options.proxyCredentials
        ? this.options.egressProxy
            .start()
            .then((server) => browser.newContext({ ...CONTEXT_OPTIONS, proxy: { server, bypass: "<-loopback>", ...options.proxyCredentials } }))
        : browser.newContext(CONTEXT_OPTIONS);
      try {
        context = await Promise.race([pendingContext, deadline]);
      } catch (error) {
        // If the deadline won, close the context once it eventually materialises.
        pendingContext.then((late) => late.close()).catch(() => undefined);
        if (error instanceof DiscoveryError) throw error;
        throw new DiscoveryError("BROWSER_FAILURE", { message: "Could not create a browser context.", cause: error });
      }
      this.contexts.add(context);

      const task = work(context);
      task.catch(() => undefined);
      return await Promise.race([task, deadline]);
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
      if (context) await this.closeContext(context);
      release();
    }
  }

  /** Close every context and the browser process. Safe to call repeatedly. */
  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    await Promise.all([...this.contexts].map((context) => this.closeContext(context)));
    const browser = this.browser ?? (this.launching ? await this.launching.catch(() => null) : null);
    this.browser = null;
    this.launching = null;
    if (browser) await browser.close().catch(() => undefined);
    await this.options.egressProxy.stop();
  }

  /** Test hook: the live browser instance, if launched. */
  get currentBrowser(): Browser | null {
    return this.browser;
  }

  private async getBrowser(): Promise<Browser> {
    if (this.browser?.isConnected()) return this.browser;
    if (this.launching) return this.launching;

    this.launching = (async () => {
      try {
        const proxyServer = await this.options.egressProxy.start();
        const browser = await chromium.launch({
          headless: true,
          chromiumSandbox: this.options.chromiumSandbox,
          timeout: this.options.launchTimeoutMs,
          proxy: { server: proxyServer, bypass: "<-loopback>" },
          args: LAUNCH_ARGS,
          handleSIGINT: false,
          handleSIGTERM: false,
          handleSIGHUP: false
        });
        browser.on("disconnected", () => {
          if (this.browser === browser) this.browser = null;
          this.contexts.clear();
        });
        this.browser = browser;
        return browser;
      } catch (error) {
        throw new DiscoveryError("BROWSER_FAILURE", { message: "The discovery browser could not be launched.", cause: error });
      } finally {
        this.launching = null;
      }
    })();
    return this.launching;
  }

  private async closeContext(context: BrowserContext): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), this.options.contextCloseTimeoutMs);
    });
    try {
      const outcome = await Promise.race([context.close().then(() => "closed" as const), timedOut]);
      if (outcome === "timeout") {
        // A context that cannot be closed indicates a wedged browser: kill it so
        // the next session starts from a clean process instead of leaking.
        const browser = this.browser;
        this.browser = null;
        await browser?.close().catch(() => undefined);
      }
    } catch {
      // Context already gone (e.g. browser crashed): nothing left to release.
    } finally {
      if (timer) clearTimeout(timer);
      this.contexts.delete(context);
    }
  }
}

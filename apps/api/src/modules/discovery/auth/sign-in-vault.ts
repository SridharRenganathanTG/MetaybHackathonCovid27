import type { SignInCredentials } from "./sign-in.js";

interface Entry {
  owner: string;
  credentials: SignInCredentials;
  loginUrl: string;
  expiresAt: number;
}

/**
 * Demo-account credentials for a prepared product, kept only in this process's memory, bound to the graph
 * and its owner, and dropped when the graph expires. Never persisted, logged or returned with the graph:
 * only the agent's own sign-in call reads them back (POST /graph/:graphId/sign-in-credential).
 */
export class SignInVault {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly maxEntries = 200,
    private readonly now: () => number = Date.now
  ) {}

  put(graphId: string, owner: string, credentials: SignInCredentials, loginUrl: string, expiresAt: string | number): void {
    this.sweep();
    if (this.entries.size >= this.maxEntries) this.entries.delete(this.entries.keys().next().value!);
    const until = typeof expiresAt === "number" ? expiresAt : Date.parse(expiresAt);
    this.entries.set(graphId, { owner, credentials: { ...credentials }, loginUrl, expiresAt: until });
  }

  /** The credentials for a graph, for its owner only; null when there are none or they have expired. */
  get(graphId: string, owner: string): { username: string; password: string; loginUrl: string } | null {
    const entry = this.entries.get(graphId);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(graphId);
      return null;
    }
    if (entry.owner !== owner) return null;
    return { ...entry.credentials, loginUrl: entry.loginUrl };
  }

  has(graphId: string): boolean {
    return this.entries.has(graphId);
  }

  delete(graphId: string): void {
    this.entries.delete(graphId);
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, entry] of this.entries) if (entry.expiresAt <= now) this.entries.delete(id);
  }
}

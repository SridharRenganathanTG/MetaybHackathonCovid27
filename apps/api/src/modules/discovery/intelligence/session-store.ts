import type { ExplorationResult, StateSnapshot } from "../exploration/exploration.types.js";
import type { AnalysisResult } from "./analysis.service.js";

/** Most recent analyses kept per session for graph construction (Phase 4). */
export const MAX_ANALYSES_PER_SESSION = 5;

/**
 * Bounded, expiring in-memory store of server-owned exploration sessions.
 *
 * Semantic analysis only ever reads sessions from here, so every evidence id
 * it validates against was produced by this server's own browser, never
 * supplied by a client. Each session is bound to the client identity that
 * created it (API-key digest or remote address); other clients cannot read
 * it. Persistence across restarts is out of scope for this phase.
 */

export interface StoredSession {
  sessionId: string;
  owner: string;
  result: ExplorationResult;
  snapshots: StateSnapshot[];
  createdAt: number;
  expiresAt: number;
  /** AI requests already spent on this session (cache hits excluded). */
  aiRequestsUsed: number;
  /** Completed analyses of this session (server-produced, newest last). */
  analyses: AnalysisResult[];
}

export interface SessionStoreOptions {
  ttlMs: number;
  maxSessions: number;
  now?: () => number;
}

export class SessionStore {
  private readonly sessions = new Map<string, StoredSession>();
  private readonly now: () => number;

  constructor(private readonly options: SessionStoreOptions) {
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    this.evictExpired();
    return this.sessions.size;
  }

  put(entry: { owner: string; result: ExplorationResult; snapshots: StateSnapshot[] }): StoredSession {
    this.evictExpired();
    const createdAt = this.now();
    const stored: StoredSession = {
      sessionId: entry.result.session.sessionId,
      owner: entry.owner,
      result: entry.result,
      snapshots: entry.snapshots,
      createdAt,
      expiresAt: createdAt + this.options.ttlMs,
      aiRequestsUsed: 0,
      analyses: []
    };
    this.sessions.delete(stored.sessionId);
    this.sessions.set(stored.sessionId, stored);
    while (this.sessions.size > this.options.maxSessions) {
      const oldest = this.sessions.keys().next().value;
      if (oldest === undefined) break;
      this.sessions.delete(oldest);
    }
    return stored;
  }

  /** Returns the session only for its owner and only while it has not expired. */
  get(sessionId: string, owner: string): StoredSession | null {
    const stored = this.sessions.get(sessionId);
    if (!stored) return null;
    if (stored.expiresAt <= this.now()) {
      this.sessions.delete(sessionId);
      return null;
    }
    return stored.owner === owner ? stored : null;
  }

  /** Keeps a completed analysis with its session (bounded, oldest dropped first). */
  recordAnalysis(session: StoredSession, analysis: AnalysisResult): void {
    session.analyses.push(analysis);
    while (session.analyses.length > MAX_ANALYSES_PER_SESSION) session.analyses.shift();
  }

  clear(): void {
    this.sessions.clear();
  }

  private evictExpired(): void {
    const now = this.now();
    for (const [id, stored] of this.sessions) {
      if (stored.expiresAt <= now) this.sessions.delete(id);
    }
  }
}

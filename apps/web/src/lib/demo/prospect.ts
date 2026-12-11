/** Who asked for the demo. Kept in this browser (not in the URL), keyed by session. */
export type Prospect = { name: string; email: string; company: string; url?: string };

const key = (sessionId: string) => `metamate:prospect:${sessionId}`;

export function saveProspect(sessionId: string, p: Prospect) {
  try {
    localStorage.setItem(key(sessionId), JSON.stringify(p));
    localStorage.setItem(LAST, JSON.stringify(p));
  } catch {}
}

const LAST = "metamate:prospect:last";

/** The most recent details typed in this browser, so "Schedule for later" doesn't ask again. */
export function rememberProspect(p: Prospect) {
  try {
    localStorage.setItem(LAST, JSON.stringify(p));
  } catch {}
}

export function lastProspect(): Prospect | null {
  try {
    const raw = localStorage.getItem(LAST);
    return raw ? (JSON.parse(raw) as Prospect) : null;
  } catch {
    return null;
  }
}

export function loadProspect(sessionId: string): Prospect | null {
  try {
    const raw = localStorage.getItem(key(sessionId));
    return raw ? (JSON.parse(raw) as Prospect) : null;
  } catch {
    return null;
  }
}

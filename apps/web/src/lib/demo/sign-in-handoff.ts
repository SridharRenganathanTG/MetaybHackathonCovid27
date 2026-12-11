/**
 * Carries a demo account from the "Start a demo" popup to the call page in the same tab.
 * Kept in sessionStorage (this tab only, never sent to a server, never in the URL) and removed as soon as
 * the call page reads it.
 */
export type SignInHandoff = { username: string; password: string };

const key = (id: string) => `metamate.signin.${id}`;

export function handOffSignIn(id: string, account: SignInHandoff): void {
  try {
    sessionStorage.setItem(key(id), JSON.stringify(account));
  } catch {
    // Storage blocked: the call page asks for the account instead.
  }
}

export function takeSignIn(id: string): SignInHandoff | null {
  try {
    const raw = sessionStorage.getItem(key(id));
    sessionStorage.removeItem(key(id));
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<SignInHandoff>;
    return typeof v.username === "string" &&
      typeof v.password === "string" &&
      v.username &&
      v.password
      ? { username: v.username, password: v.password }
      : null;
  } catch {
    return null;
  }
}

// Signing in to a product prepared behind a login, before the demo starts: the demo account discovery used
// is typed into the product's own login form through the browser tools. Deterministic: the fields come from
// the page snapshot (a password textbox and the text field before it), never from the model, and nothing
// typed here is ever logged or shown to the model (tool results of these calls are dropped).

export interface SignInAccount {
	username: string;
	password: string;
	/** Where discovery found the login form. */
	loginUrl: string;
}

type BrowserCall = (name: string, args: Record<string, unknown>) => Promise<{ ok: boolean; text: string }>;

export type SignInResult = { ok: true } | { ok: false; reason: 'no_login_form' | 'rejected' | 'browser_error' };

const PASSWORD_NAME = /pass(?:word|code|phrase)?|\bpwd\b|\bpin\b/i;
const USERNAME_NAME = /e-?mail|user|login|account|phone|\bid\b/i;
const TEXTBOX = /^\s*- textbox(?: "((?:[^"\\]|\\.)*)")?[^\n]*?\[ref=([^\]\s]+)\]/gm;

interface Field {
	name: string;
	ref: string;
}

/** The login form in a snapshot: its password textbox and the username textbox before it, if both are there. */
export function loginFields(snapshot: string): { username: Field; password: Field } | null {
	const boxes: Field[] = [...snapshot.matchAll(TEXTBOX)].map((m) => ({ name: (m[1] ?? '').replace(/\\"/g, '"'), ref: m[2] }));
	const at = boxes.findIndex((b) => PASSWORD_NAME.test(b.name));
	if (at < 0) return null;
	const before = boxes.slice(0, at).reverse();
	const username = before.find((b) => USERNAME_NAME.test(b.name)) ?? before[0];
	return username ? { username, password: boxes[at] } : null;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Opens the login page, signs in and waits for the login form to go away (up to ~8 s). */
export async function signInWithAccount(call: BrowserCall, account: SignInAccount): Promise<SignInResult> {
	const nav = await call('browser_navigate', { url: account.loginUrl });
	if (!nav.ok) return { ok: false, reason: 'browser_error' };
	let fields = loginFields((await call('browser_snapshot', {})).text);
	for (let i = 0; !fields && i < 3; i++) {
		await pause(800);
		fields = loginFields((await call('browser_snapshot', {})).text);
	}
	if (!fields) return { ok: false, reason: 'no_login_form' };

	// Typed one character at a time so it reads as a person signing in on the shared screen.
	const user = await call('browser_type', { target: fields.username.ref, element: 'Username field', text: account.username, slowly: true });
	if (!user.ok) return { ok: false, reason: 'browser_error' };
	const pass = await call('browser_type', { target: fields.password.ref, element: 'Password field', text: account.password, submit: true });
	if (!pass.ok) return { ok: false, reason: 'browser_error' };

	for (let i = 0; i < 10; i++) {
		await pause(800);
		const snap = await call('browser_snapshot', {});
		if (snap.ok && !loginFields(snap.text)) return { ok: true };
	}
	return { ok: false, reason: 'rejected' };
}

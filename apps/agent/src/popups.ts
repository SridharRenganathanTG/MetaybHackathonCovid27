// Website popups (newsletter modals, promo dialogs, "chat with us" panels) during a guided demo.
// Deterministic and narrow: Escape first; if the popup stays, click only a control inside the open dialog whose
// whole name is a plain dismissal ("Close", "×", "No thanks", "Not now"...). Never consent, subscribe or submit.

const DISMISS_NAME = /^\s*(?:close|close (?:dialog|modal|popup|window|banner)|dismiss|[x×✕✖]|no,? thanks?|not now|maybe later|skip|got it|ok(?:ay)?|continue browsing)\s*$/i;
const CONTROL = /^\s*- (?:button|link)(?: "((?:[^"\\]|\\.)*)")?[^\n]*?\[ref=([^\]\s]+)\]/gm;

/** The open dialog's subtree from an aria snapshot, or undefined. */
export function dialogIn(snapshot: string): string | undefined {
	const lines = snapshot.split(/\r?\n/);
	const at = lines.findIndex((l) => /^\s*- (alertdialog|dialog)\b/.test(l));
	if (at < 0) return undefined;
	const indent = lines[at]!.search(/\S/);
	let end = at + 1;
	while (end < lines.length && (lines[end]!.trim() === '' || lines[end]!.search(/\S/) > indent)) end++;
	return lines.slice(at, end).join('\n');
}

/** A plain dismissal control inside a dialog subtree, or undefined. */
export function dismissControlIn(dialog: string): { name: string; ref: string } | undefined {
	for (const m of dialog.matchAll(CONTROL)) {
		const name = (m[1] ?? '').replace(/\\"/g, '"');
		if (DISMISS_NAME.test(name)) return { name, ref: m[2]! };
	}
	return undefined;
}

type BrowserCall = (name: string, args: Record<string, unknown>) => Promise<{ ok: boolean; text: string }>;

/** Closes a popup over the page, if there is one. 'none' | 'closed' | 'still_open'. */
export async function dismissPopup(call: BrowserCall): Promise<'none' | 'closed' | 'still_open'> {
	const first = dialogIn((await call('browser_snapshot', {})).text);
	if (!first) return 'none';
	await call('browser_press_key', { key: 'Escape' });
	const after = dialogIn((await call('browser_snapshot', {})).text);
	if (!after) return 'closed';
	const control = dismissControlIn(after);
	if (!control) return 'still_open';
	await call('browser_click', { target: control.ref, element: `${control.name || 'Close'} button in a popup` });
	return dialogIn((await call('browser_snapshot', {})).text) ? 'still_open' : 'closed';
}

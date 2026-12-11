import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dialogIn, dismissControlIn, dismissPopup } from './popups.ts';

const PAGE = '- heading "Home" [level=1] [ref=e1]\n- link "About" [ref=e2]';
const MODAL = (buttons: string[]) => `${PAGE}\n- dialog "Join our newsletter" [ref=e9]:\n  - heading "Get 10% off" [ref=e10]\n${buttons.map((b) => `  ${b}`).join('\n')}`;

test('dismissControlIn picks only a plain dismissal inside the dialog', () => {
	assert.deepEqual(dismissControlIn(dialogIn(MODAL(['- button "Subscribe" [ref=e11]', '- button "Close" [ref=e12]']))!), { name: 'Close', ref: 'e12' });
	assert.deepEqual(dismissControlIn(dialogIn(MODAL(['- button "×" [ref=e13]']))!)?.ref, 'e13');
	assert.deepEqual(dismissControlIn(dialogIn(MODAL(['- link "No thanks" [ref=e14]']))!)?.ref, 'e14');
	// Never consent, subscribe or anything merely containing a dismissal word.
	for (const b of ['- button "Accept all cookies" [ref=e15]', '- button "Subscribe" [ref=e16]', '- button "Close my account" [ref=e17]', '- button [ref=e18]']) {
		assert.equal(dismissControlIn(dialogIn(MODAL([b]))!), undefined, b);
	}
});

function fake(snapshots: string[]) {
	const calls: string[] = [];
	const call = async (name: string, args: Record<string, unknown>) => {
		calls.push(name === 'browser_click' ? `click ${args.target}` : name === 'browser_press_key' ? `key ${args.key}` : name);
		return { ok: true, text: name === 'browser_snapshot' ? (snapshots.shift() ?? PAGE) : '' };
	};
	return { call, calls };
}

test('dismissPopup: nothing to do without a popup', async () => {
	const b = fake([PAGE]);
	assert.equal(await dismissPopup(b.call), 'none');
	assert.deepEqual(b.calls, ['browser_snapshot']);
});

test('dismissPopup: Escape first, then the dialog\'s own Close button', async () => {
	const modal = MODAL(['- button "Subscribe" [ref=e11]', '- button "Close" [ref=e12]']);
	const esc = fake([modal, PAGE]);
	assert.equal(await dismissPopup(esc.call), 'closed');
	assert.deepEqual(esc.calls, ['browser_snapshot', 'key Escape', 'browser_snapshot']);

	const click = fake([modal, modal, PAGE]);
	assert.equal(await dismissPopup(click.call), 'closed');
	assert.deepEqual(click.calls, ['browser_snapshot', 'key Escape', 'browser_snapshot', 'click e12', 'browser_snapshot']);
});

test('dismissPopup leaves a popup with no plain dismissal alone', async () => {
	const modal = MODAL(['- button "Accept" [ref=e11]']);
	const b = fake([modal, modal]);
	assert.equal(await dismissPopup(b.call), 'still_open');
	assert.ok(!b.calls.some((c) => c.startsWith('click')));
});

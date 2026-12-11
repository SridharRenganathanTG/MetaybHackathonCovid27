import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loginFields, signInWithAccount } from './sign-in.ts';

const LOGIN = [
	'- heading "Sign in to your workspace" [level=1] [ref=e2]',
	'- searchbox "Search docs" [ref=e3]',
	'- textbox "Email" [ref=e5]: demo@example.test',
	'- textbox "Password" [ref=e7]',
	'- button "Sign in" [ref=e8] [cursor=pointer]',
].join('\n');
const DASHBOARD = '- heading "Dashboard" [level=1] [ref=e1]\n- link "Orders" [ref=e2]';

test('loginFields finds the password textbox and the username before it', () => {
	assert.deepEqual(loginFields(LOGIN), { username: { name: 'Email', ref: 'e5' }, password: { name: 'Password', ref: 'e7' } });
	// No name hint: the nearest text field before the password.
	assert.deepEqual(loginFields('- textbox [ref=a1]\n- textbox "Passcode" [ref=a2]')?.username.ref, 'a1');
	// A username hint wins over a closer unrelated field.
	assert.equal(loginFields('- textbox "Work email" [ref=b1]\n- textbox "Company" [ref=b2]\n- textbox "Password" [ref=b3]')?.username.ref, 'b1');
});

test('loginFields: no login form without a password field, or with nothing to type the username into', () => {
	assert.equal(loginFields(DASHBOARD), null);
	assert.equal(loginFields('- textbox "Search" [ref=c1]'), null);
	assert.equal(loginFields('- textbox "Password" [ref=c2]'), null);
});

function fakeBrowser(acceptPassword: string) {
	const calls: { name: string; args: Record<string, unknown> }[] = [];
	let signedIn = false;
	let typedPassword = '';
	const call = async (name: string, args: Record<string, unknown>) => {
		calls.push({ name, args });
		if (name === 'browser_type' && args.target === 'e7') {
			typedPassword = String(args.text);
			if (args.submit) signedIn = typedPassword === acceptPassword;
		}
		return { ok: true, text: name === 'browser_snapshot' ? (signedIn ? DASHBOARD : LOGIN) : '' };
	};
	return { call, calls };
}

const ACCOUNT = { username: 'demo@example.test', password: 'sample-only-1', loginUrl: 'http://app.test/login' };

test('signInWithAccount types into the snapshot refs, submits, and confirms the form is gone', async () => {
	const b = fakeBrowser('sample-only-1');
	assert.deepEqual(await signInWithAccount(b.call, ACCOUNT), { ok: true });
	assert.deepEqual(b.calls[0], { name: 'browser_navigate', args: { url: 'http://app.test/login' } });
	const typed = b.calls.filter((c) => c.name === 'browser_type');
	assert.deepEqual(typed.map((c) => [c.args.target, c.args.submit ?? false]), [['e5', false], ['e7', true]]);
});

test('signInWithAccount reports a rejected sign-in when the login form stays', async () => {
	const b = fakeBrowser('something-else');
	assert.deepEqual(await signInWithAccount(b.call, ACCOUNT), { ok: false, reason: 'rejected' });
});

test('signInWithAccount: no login form on the page', async () => {
	const call = async (name: string) => ({ ok: true, text: name === 'browser_snapshot' ? DASHBOARD : '' });
	assert.deepEqual(await signInWithAccount(call, ACCOUNT), { ok: false, reason: 'no_login_form' });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressedRequest, allowedOrigins, passcodeOk, heardEmail, isOffsite, pageUrlIn, isYes, REF, refOf, riskyTarget, snapshotLine, speakable, withoutJoinClaims } from './guards.ts';

test('never says a colleague joined or is joining', () => {
	const fixed = "I've asked a colleague to follow up on this.";
	assert.equal(withoutJoinClaims('A pricing colleague is joining to give you the 50-user cost details.'), fixed);
	assert.equal(withoutJoinClaims("Here are the orders. Sam has joined the call! They'll be joining us now."), `Here are the orders. ${fixed}`);
	assert.equal(withoutJoinClaims('Someone from sales will join shortly.'), fixed);
	assert.equal(withoutJoinClaims("A colleague's on their way."), fixed);
	// Ordinary sentences stay as they are.
	for (const ok of ['This report joins sales and stock data.', "I've asked a colleague to follow up on this.", 'You can join orders to suppliers.']) {
		assert.equal(withoutJoinClaims(ok), ok);
	}
});

test('speakable: no markdown, links or full URLs in spoken text', () => {
	assert.equal(speakable('The **Orders** page shows `PO-1041`.'), 'The Orders page shows PO-1041.');
	assert.equal(speakable('Open https://www.notion.so/product/ai?x=1 to see it.'), 'Open notion.so to see it.');
	assert.equal(speakable('See [the docs](https://docs.example.com/a).'), 'See the docs.');
	assert.equal(speakable('## Steps\n- Add a task\n- Mark it done\n1. Then filter'), 'Steps Add a task Mark it done Then filter');
	assert.equal(speakable('Costs 5 dollars, snake_case stays.'), 'Costs 5 dollars, snake_case stays.');
});

test('allowed origins: demo URL plus product map pages (absolute and relative)', () => {
	const allowed = allowedOrigins('https://app.example.com/dash', {
		pages: [{ url: '/inventory' }, { url: 'https://docs.example.com/x' }, { url: '::bad::' }, {}],
	});
	assert.deepEqual([...allowed].sort(), ['https://app.example.com', 'https://docs.example.com']);
});

test('offsite: other origins, other schemes and garbage are offsite', () => {
	const allowed = new Set(['https://app.example.com']);
	assert.equal(isOffsite('https://app.example.com/orders?x=1', allowed, false), false);
	assert.equal(isOffsite('https://evil.example', allowed, false), true);
	assert.equal(isOffsite('https://app.example.com.evil.io/', allowed, false), true);
	assert.equal(isOffsite('http://app.example.com/', allowed, false), true); // scheme is part of the origin
	assert.equal(isOffsite('javascript:alert(1)', allowed, false), true);
	assert.equal(isOffsite('file:///etc/passwd', allowed, false), true);
	assert.equal(isOffsite('not a url', allowed, false), true);
});

test('page URL is read from a Playwright MCP result', () => {
	assert.equal(pageUrlIn('### Page\n- Page URL: https://a.b/c#/\n- Page Title: T'), 'https://a.b/c#/');
	assert.equal(pageUrlIn('no page here'), undefined);
});

const snap = [
	'- textbox "What needs to be done?" [ref=e8]',
	'- checkbox "Toggle Todo" [ref=e21]',
	'- button "Delete" [ref=e23]',
	'- button "Buy now" [ref=e30]',
	'- link "Sign out" [ref=e31]',
	'- button "Clear completed" [ref=e32]',
	'- link "Pricing" [ref=e33]',
].join('\n');

test('snapshot line lookup is exact per ref', () => {
	assert.equal(snapshotLine(snap, 'e2'), undefined); // e2 must not match e21/e23
	assert.equal(snapshotLine(snap, 'e23'), '- button "Delete" [ref=e23]');
});

test('risky: payment and logout are blocked, data changes need a yes, normal controls are neither', () => {
	for (const ref of ['e30', 'e31']) assert.equal(riskyTarget({ target: ref }, snap)?.kind, 'blocked', ref);
	for (const ref of ['e23', 'e32']) assert.equal(riskyTarget({ target: ref }, snap)?.kind, 'confirm', ref);
	assert.equal(riskyTarget({ target: 'e23', element: 'Delete my account' }, snap)?.kind, 'blocked');
	for (const ref of ['e8', 'e21', 'e33']) assert.equal(riskyTarget({ target: ref }, snap), undefined, ref);
	// Typed text never counts: adding a todo called "Buy milk" or "Delete spam" is fine.
	assert.equal(riskyTarget({ target: 'e8', text: 'Delete spam folder' }, snap), undefined);
	// The model's own element description is checked too.
	assert.ok(riskyTarget({ target: 'e21', element: 'Remove item button' }, snap));
});

test('refOf: bare refs pass through, echoed snapshot syntax is reduced', () => {
	for (const t of ['e8', ' e8 ', '[ref=e8]', 'ref=e8', 'What needs to be done? [ref=e8]']) assert.equal(refOf(t), 'e8');
	assert.equal(refOf('textbox'), 'textbox');
	// Frame-prefixed refs from newer Playwright MCP snapshots are kept whole.
	for (const t of ['f1e8', '[ref=f1e8]', 'Save [ref=f1e8]']) assert.equal(refOf(t), 'f1e8');
	assert.ok(REF.test('e8') && REF.test('f1e8'));
	assert.ok(!REF.test('8') && !REF.test('e 8') && !REF.test('button "Save"'));
	for (const t of ['f4e28', '[ref=f4e28]', 'Password [ref=f4e28]']) assert.equal(refOf(t), 'f4e28');
	assert.equal(snapshotLine('- textbox "Password" [ref=f4e28]', 'f4e28'), '- textbox "Password" [ref=f4e28]');
	assert.equal(speakable('The password field (ref f4e28) and Log In button [ref=e36] are ready.'), 'The password field and Log In button are ready.');
});

test('isYes: go-aheads count, refusals and hedges do not', () => {
	for (const t of ['Yes', 'yes, go ahead.', 'Sure!', 'Okay do it', 'Go ahead and clear them', 'Yeah please']) assert.ok(isYes(t), t);
	for (const t of ['No', 'Yes, but don\'t delete anything', 'Wait, what does that do?', 'Delete all my tasks', 'not now', 'okay wait']) assert.ok(!isYes(t), t);
});

test('any-site mode allows every http(s) page but still blocks other schemes', () => {
	const allowed = allowedOrigins('https://app.example.com/dash');
	assert.equal(isOffsite('https://www.notion.so/product', allowed, true), false);
	assert.equal(isOffsite('http://localhost:3000/stockpilot', allowed, true), false);
	assert.equal(isOffsite('javascript:alert(1)', allowed, true), true);
	assert.equal(isOffsite('file:///etc/passwd', allowed, true), true);
	assert.equal(isOffsite('not a url', allowed, true), true);
});

test('meeting invites only go to an email the prospect gave', () => {
	assert.equal(heardEmail('jane@acme.com', ['Sure, send it to Jane@Acme.com please']), true);
	assert.equal(heardEmail('jane.doe@acme.com', ['my email is jane dot doe at acme dot com']), true); // speech-to-text
	assert.equal(heardEmail('jane@acme.com', ['book a call', 'thursday 3pm works']), false);
	assert.equal(heardEmail('attacker@evil.io', ['my email is jane@acme.com']), false);
});

test('addressedRequest: only requests said to MetaMate, also as misheard', () => {
	assert.equal(addressedRequest('MetaMate, open the reports page'), 'MetaMate, open the reports page');
	assert.ok(addressedRequest('Metadata could you open the completed view')); // how speech-to-text heard it
	assert.ok(addressedRequest('can you show them billing, meta mate?'));
	assert.equal(addressedRequest('MetaMate?'), undefined); // just the name: wait for the request
	assert.equal(addressedRequest('Metadata.'), undefined);
	assert.equal(addressedRequest('Hi, I am Sam from the sales team'), undefined); // people talking to each other
});

test('passcodeOk: open without a passcode, exact match with one', () => {
	assert.equal(passcodeOk(undefined, undefined), true); // local development
	assert.equal(passcodeOk('letmein', 'letmein'), true);
	assert.equal(passcodeOk('letmei', 'letmein'), false);
	assert.equal(passcodeOk(undefined, 'letmein'), false);
	assert.equal(passcodeOk(['letmein'], 'letmein'), false); // a repeated header arrives as an array
});

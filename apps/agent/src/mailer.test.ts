import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIcs } from './mailer.ts';

test('invite.ics is a REQUEST with UTC times, escaped text and every attendee', () => {
	const ics = buildIcs({
		to: ['a@example.com', 'b@example.com'],
		start: new Date('2026-12-14T09:30:00Z'),
		end: new Date('2026-12-14T10:00:00Z'),
		summary: 'Call; pricing, terms',
		description: `line one\nline two ${'x'.repeat(120)}`,
		location: 'https://192.168.1.20:3000/join/abc',
		organizer: 'me@example.com',
		uid: 'fixed@metamate',
	});
	const lines = ics.split('\r\n');
	assert.ok(lines.includes('METHOD:REQUEST'));
	assert.ok(lines.includes('DTSTART:20261214T093000Z'));
	assert.ok(lines.includes('DTEND:20261214T100000Z'));
	assert.ok(lines.includes('SUMMARY:Call\\; pricing\\, terms'));
	assert.ok(lines.every((l) => l.length <= 75), 'long lines are folded');
	const unfolded = ics.replace(/\r\n /g, '').split('\r\n');
	assert.ok(unfolded.includes('ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:b@example.com'));
	assert.ok(unfolded.includes(`DESCRIPTION:line one\\nline two ${'x'.repeat(120)}`));
});

test('with BREVO_API_KEY the invite goes over HTTPS with invite.ics attached', async () => {
	Object.assign(process.env, { SMTP_USER: 'me@example.com', BREVO_API_KEY: 'k' });
	const calls: { url: string; init: RequestInit }[] = [];
	const realFetch = globalThis.fetch;
	globalThis.fetch = (async (url: string, init: RequestInit) => {
		calls.push({ url, init });
		return new Response(JSON.stringify({ messageId: '<id@brevo>' }), { status: 201 });
	}) as typeof fetch;
	try {
		const fresh: string = './mailer.ts?brevo'; // a fresh copy of the module, so it reads the env above
		const { emailInvite } = (await import(fresh)) as typeof import('./mailer.ts');
		const r = await emailInvite({ to: ['a@example.com'], start: new Date('2026-12-14T09:30:00Z'), end: new Date('2026-12-14T10:00:00Z'), summary: 'Join', description: 'd' });
		assert.equal(r.ok, true);
		assert.equal(calls[0].url, 'https://api.brevo.com/v3/smtp/email');
		const body = JSON.parse(calls[0].init.body as string);
		assert.deepEqual(body.to, [{ email: 'a@example.com' }]);
		assert.equal(body.sender.email, 'me@example.com');
		assert.match(Buffer.from(body.attachment[0].content, 'base64').toString(), /METHOD:REQUEST/);
	} finally {
		globalThis.fetch = realFetch;
		delete process.env.BREVO_API_KEY;
	}
});

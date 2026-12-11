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

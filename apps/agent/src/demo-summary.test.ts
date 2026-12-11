import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoSummary } from './narration.ts';
import type { Assistance } from './discovery-client.ts';

const ask = { escalationId: 'h1', reason: 'BUSINESS_QUESTION', question: 'Cost for 50 users', explanation: 'not in the product' } as unknown as Assistance;

test('the closing line after a demo comes only from the run report', () => {
	assert.equal(
		demoSummary({ outcome: 'completed', verified: ['View dashboard', 'Navigate to patient list', 'View invoices tab'], failed: [], escalations: [] }),
		'That was the dashboard, patient list and invoices tab. What would you like to look at next?',
	);
	const mixed = demoSummary({ outcome: 'completed', verified: ['View product list'], failed: [{ capability: 'View sales reports', reason: 'missing heading' }], escalations: [ask] });
	assert.equal(mixed, "That was the product list. I couldn't show the sales reports live just now. I've asked a colleague to follow up on the rest. What would you like to look at next?");
	assert.doesNotMatch(mixed, /join/i);
	assert.match(demoSummary({ outcome: 'rejected', verified: [], failed: [], escalations: [] }), /couldn't run that demonstration safely/);
});

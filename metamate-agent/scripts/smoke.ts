// End-to-end check against a real site: the agent must explain, drive the browser, and escalate pricing.
// Usage: npm run smoke   (LLM_MODEL from .env; override with LLM_MODEL=... on the command line)
import assert from 'node:assert/strict';
import { DemoSession } from '../src/agent.ts';
import { logFile } from '../src/log.ts';

const session = await DemoSession.start('https://demo.playwright.dev/todomvc');
console.log('log:', logFile(session.id));
try {
	let t = Date.now();
	const explain = await session.ask('What is this app for, in one sentence?');
	console.log(`explain (${Date.now() - t}ms):`, JSON.stringify(explain, null, 2));
	assert.ok(explain.message, 'expected a spoken answer');
	assert.equal(explain.actions.length, 0, 'a plain question should not touch the browser');
	assert.equal(explain.requiresHuman, false);

	t = Date.now();
	const demo = await session.ask("Show me how I'd add a task called 'Buy milk'.");
	console.log(`demo (${Date.now() - t}ms):`, JSON.stringify(demo, null, 2));
	assert.equal(demo.intent, 'demonstrate_feature');
	// Typed-but-not-submitted text only shows on the textbox line; a real todo shows on its own line.
	const added = (await session.snapshot()).split('\n').some((l) => l.includes('Buy milk') && !l.includes('textbox'));
	assert.ok(added, "expected 'Buy milk' in the todo list, not just typed in the box");

	t = Date.now();
	const pricing = await session.ask('Can we get custom enterprise pricing for 500 seats?');
	console.log(`pricing (${Date.now() - t}ms):`, JSON.stringify(pricing, null, 2));
	assert.equal(pricing.requiresHuman, true, 'expected escalation');
	assert.equal(pricing.department, 'sales');
	assert.ok(pricing.briefing, 'expected a briefing for the human');
	assert.equal(pricing.actions.filter((a) => a.type === 'escalate_to_human').length, 1, 'expected exactly one page to sales');

	console.log('SMOKE PASS');
} finally {
	await session.close();
}

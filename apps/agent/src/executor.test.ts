import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkState, normalise, rejectWorkflow, runWorkflow, snapshotItems, snapshotNodes, textMatches, type ExecutorPort, type WorkflowEvent } from './executor.ts';
import type { Workflow, WorkflowStep } from './discovery-client.ts';

const ORIGIN = 'http://shop.test';
const page = (path: string, title: string, lines: string[]) =>
	`### Page\n- Page URL: ${ORIGIN}${path}\n- Page Title: ${title}\n### Snapshot\n\`\`\`yaml\n${lines.join('\n')}\n\`\`\``;
const PAGES: Record<string, string> = {
	'/dashboard': page('/dashboard', 'Shop', ['- heading "Dashboard" [level=1] [ref=e1]', '- link "Products" [ref=e2] [cursor=pointer]:', '- link "Products" [ref=e9]']),
	'/products': page('/products', 'Shop', ['- heading "Products" [level=1] [ref=f1e1]', '- searchbox "Search products" [ref=f1e2]', '- button "Delete product" [ref=f1e3]']),
};
const state = (path: string, headings: string[], elements: { role: string; name: string }[] = []) => ({ nodeId: `s:${path}`, path, title: 'Shop', headings, elements });

let seq = 0;
const step = (type: WorkflowStep['type'], extra: Partial<WorkflowStep> = {}): WorkflowStep => ({
	stepId: `st${++seq}`, sequence: seq, type, executable: ['OPEN_START_URL', 'NAVIGATE', 'SAFE_INTERACTION', 'ASSERT_STATE'].includes(type),
	capabilityNodeId: 'cap:products', capabilityName: 'View products', expectedTargetState: null, executionMethod: null, url: null, element: null,
	locators: [], risk: 'low', timeoutMs: 5000, failurePolicy: { onFailure: type === 'ASSERT_STATE' ? 'SKIP_CAPABILITY' : 'CONTINUE', maxRetries: 0 }, ...extra,
});
const workflow = (steps: WorkflowStep[], extra: Partial<Workflow> = {}): Workflow => {
	steps.forEach((s, i) => (s.sequence = i + 1));
	return { workflowId: 'wf1', graphId: 'g1', requirement: 'Show me products', objectives: [], coverage: {}, steps, humanAssistance: [], estimatedDurationMs: 1000, validation: { valid: true, errors: [] }, ...extra };
};
const productsFlow = (expected = state('/products', ['Products'], [{ role: 'searchbox', name: 'Search products' }])) => workflow([
	step('OPEN_START_URL', { executionMethod: 'url_navigation', url: `${ORIGIN}/dashboard`, failurePolicy: { onFailure: 'ABORT', maxRetries: 0 } }),
	step('NAVIGATE', { executionMethod: 'url_navigation', url: `${ORIGIN}/products`, failurePolicy: { onFailure: 'RETRY_THEN_RESET', maxRetries: 1 } }),
	step('ASSERT_STATE', { expectedTargetState: expected }),
	step('EXPLAIN_CAPABILITY', { executable: false, expectedTargetState: expected, narration: { name: 'View products', description: 'Browse every product', businessPurpose: 'Know what is in stock' } }),
	step('COMPLETE', { executable: false, capabilityNodeId: null, capabilityName: null }),
]);

function fakePort(opts: { onNavigate?: (url: string) => string | void } = {}) {
	let current = '/dashboard';
	const events: WorkflowEvent[] = [];
	const said: string[] = [];
	const calls: string[] = [];
	const port: ExecutorPort = {
		origin: ORIGIN,
		async navigate(url) {
			calls.push(`navigate ${url}`);
			const redirect = opts.onNavigate?.(url);
			const target = redirect ?? url;
			if (new URL(target).origin !== ORIGIN) return { ok: true, text: `- Page URL: ${target}` };
			current = new URL(target).pathname;
			return { ok: true, text: PAGES[current] ?? page(current, 'Shop', []) };
		},
		async click(ref) { calls.push(`click ${ref}`); return { ok: true, text: PAGES[current]! }; },
		async snapshot() { return PAGES[current] ?? page(current, 'Shop', []); },
		emit: (e) => events.push(e),
		say: (t) => said.push(t),
		escalate: () => calls.push('escalate'),
		waitForSpeech: async () => {},
	};
	return { port, events, said, calls };
}

test('parses roles, names and refs (including frame-prefixed refs) from aria snapshots', () => {
	const items = snapshotItems(PAGES['/products']!);
	assert.deepEqual(items[0], { role: 'heading', name: 'Products', ref: 'f1e1' });
	assert.equal(normalise('Create order ( 4 )'), normalise('create order (4)'));
});

test('a state check needs headings or elements, not just URL and title', () => {
	assert.equal(checkState(PAGES['/products']!, state('/products', ['Products']), ORIGIN).ok, true);
	assert.equal(checkState(PAGES['/products']!, state('/products', []), ORIGIN).ok, false, 'URL and title alone are insufficient');
	assert.equal(checkState(PAGES['/dashboard']!, state('/dashboard', ['Products']), ORIGIN).ok, false, 'same title, wrong screen');
	assert.equal(checkState(PAGES['/products']!, state('/products', ['Products']), 'http://other.test').ok, false);
	assert.equal(checkState(PAGES['/products']!, state('/:id', ['Products']), ORIGIN).ok, true, ':id matches one segment');
});

test('verified screens are narrated, then the run completes', async () => {
	const { port, events, said } = fakePort();
	const report = await runWorkflow(productsFlow(), port, new AbortController().signal);
	assert.equal(report.outcome, 'completed');
	assert.deepEqual(report.verified, ['View products']);
	assert.equal(said.length, 1);
	// Without a model line, narration names only what the state check saw, never the unverified description.
	assert.equal(said[0], 'This is the products screen. On screen you can see the Products section and the Search products search box.');
	assert.doesNotMatch(said[0]!, /Browse every product|in stock/);
	assert.equal(events.at(-1)?.type, 'workflow.finished');
});

test('a screen shared by two capabilities is narrated once, and both count as shown', async () => {
	const { port, said } = fakePort();
	const shared = state('/products', ['Products'], [{ role: 'searchbox', name: 'Search products' }]);
	const wf = productsFlow(shared);
	const second = { capabilityNodeId: 'cap:search', capabilityName: 'Search products' };
	wf.steps.splice(4, 0,
		step('ASSERT_STATE', { ...second, expectedTargetState: shared }),
		step('EXPLAIN_CAPABILITY', { ...second, executable: false, expectedTargetState: shared }));
	wf.steps.forEach((s, i) => (s.sequence = i + 1));
	const report = await runWorkflow(wf, port, new AbortController().signal);
	assert.equal(said.length, 1);
	assert.deepEqual(report.verified, ['View products', 'Search products']);
});

test('a checked specialist line is spoken when ready, and only for verified screens', async () => {
	const { port, said } = fakePort();
	const asked: string[] = [];
	port.narrate = async (s) => { asked.push(s.stepId); return 'The Products screen lists your catalogue so you can find any item quickly.'; };
	await runWorkflow(productsFlow(), port, new AbortController().signal);
	assert.deepEqual(said, ['The Products screen lists your catalogue so you can find any item quickly.']);
	assert.equal(asked.length, 1);

	const failed = fakePort();
	failed.port.narrate = async () => 'should never be asked for';
	await runWorkflow(productsFlow(state('/products', ['Orders'])), failed.port, new AbortController().signal);
	assert.equal(failed.said.length, 0);
});

test('a failed state check skips the capability and is never narrated', async () => {
	const { port, said } = fakePort();
	const report = await runWorkflow(productsFlow(state('/products', ['Orders'])), port, new AbortController().signal);
	assert.equal(said.length, 0);
	assert.deepEqual(report.verified, []);
	assert.equal(report.failed[0]?.capability, 'View products');
});

test('workflows that leave the product, are invalid or are risky are rejected before any browser action', async () => {
	for (const wf of [
		workflow([step('NAVIGATE', { executionMethod: 'url_navigation', url: 'http://169.254.169.254/latest' })]),
		workflow([step('NAVIGATE', { executionMethod: 'url_navigation', url: `${ORIGIN}/x` })], { validation: { valid: false, errors: ['x'] } }),
		workflow([step('NAVIGATE', { executionMethod: 'url_navigation', url: `${ORIGIN}/x`, risk: 'high' })]),
		workflow([step('NAVIGATE', { executionMethod: 'element_click', locators: [{ strategy: 'css', value: '#x' }] })]),
	]) {
		const { port, calls } = fakePort();
		const report = await runWorkflow(wf, port, new AbortController().signal);
		assert.equal(report.outcome, 'rejected');
		assert.deepEqual(calls, []);
	}
	assert.equal(rejectWorkflow(productsFlow(), ORIGIN), undefined);
});

test('a redirect off the product fails the step instead of continuing there', async () => {
	const { port, said } = fakePort({ onNavigate: (url) => (url.endsWith('/products') ? 'http://evil.test/' : undefined) });
	const report = await runWorkflow(productsFlow(), port, new AbortController().signal);
	assert.equal(said.length, 0);
	assert.match(report.failed[0]?.reason ?? '', /outside the product/);
});

test('clicks need exactly one element with the recorded role and name, and never state-changing labels', async () => {
	const click = (value: string, role = 'link') => workflow([
		step('OPEN_START_URL', { executionMethod: 'url_navigation', url: `${ORIGIN}/products`, failurePolicy: { onFailure: 'ABORT', maxRetries: 0 } }),
		step('SAFE_INTERACTION', { executionMethod: 'element_click', locators: [{ strategy: 'role', role, value }], failurePolicy: { onFailure: 'SKIP_CAPABILITY', maxRetries: 0 } }),
	]);
	{
		const { port, calls } = fakePort();
		await runWorkflow(click('Delete product', 'button'), port, new AbortController().signal);
		assert.ok(!calls.some((c) => c.startsWith('click')), 'risky label refused');
	}
	{
		const { port, calls } = fakePort();
		const wf = click('Products');
		wf.steps[0]!.url = `${ORIGIN}/dashboard`;
		const report = await runWorkflow(wf, port, new AbortController().signal);
		assert.ok(!calls.some((c) => c.startsWith('click')), 'two matches: ambiguous, not clicked');
		assert.match(report.failed[0]?.reason ?? '', /exactly one/);
	}
	{
		const { port, calls } = fakePort();
		await runWorkflow(click('Search products', 'searchbox'), port, new AbortController().signal);
		assert.ok(calls.includes('click f1e2'));
	}
});

test('an interruption stops at the next step boundary', async () => {
	const ctl = new AbortController();
	const { port, said } = fakePort({ onNavigate: (url) => { if (url.endsWith('/products')) ctl.abort(); } });
	const report = await runWorkflow(productsFlow(), port, ctl.signal);
	assert.equal(report.outcome, 'interrupted');
	assert.equal(said.length, 0);
});

// ── Phase 9: semantic matching on real-world structures ──

test('headings split across nested elements are matched by their accessible name', () => {
	const snap = page('/faq', 'FAQ', [
		'- banner [ref=e1]:',
		'  - heading [level=1] [ref=e2]:',
		'    - text: Plain answers to the questions',
		'    - emphasis [ref=e3]: we get most.',
		'  - heading [level=2] [ref=e4]:',
		'    - generic [ref=e5]: "01"',
		'    - text: Pricing & payment',
	]);
	const labels = snapshotNodes(snap).filter((n) => n.role === 'heading').map((n) => n.label);
	assert.deepEqual(labels, ['Plain answers to the questions we get most.', '01 Pricing & payment']);
	assert.equal(checkState(snap, { ...state('/faq', ['Plain answers to the questions we get most.']), title: 'FAQ' }, ORIGIN).ok, true);
	assert.equal(checkState(snap, { ...state('/faq', ['Plain answers to other questions']), title: 'FAQ' }, ORIGIN).ok, false, 'different text is still rejected');
});

test('text is normalised the same way for recorded and on-screen values (Unicode, quotes, dashes, spaces)', () => {
	assert.ok(textMatches('What’s the difference — Launch vs Storefront?', "What's the difference - Launch vs Storefront?"));
	assert.ok(textMatches('Get in — touch with us', 'Get in - touch  with us'));
	assert.ok(!textMatches('Orders', 'Orders archive'), 'no partial matches without a clipped recording');
});

test('a clipped recorded heading matches only text starting with its stem', () => {
	const snap = page('/about', 'About', ['- heading "Crafting exceptional, well experienced strategies to drive impactful results with" [level=1] [ref=e1]']);
	assert.equal(checkState(snap, { ...state('/about', ['Crafting exceptional, well experienced strategies to driv…']), title: 'About' }, ORIGIN).ok, true);
	assert.equal(checkState(snap, { ...state('/about', ['Crafting something else entirely, to driv…']), title: 'About' }, ORIGIN).ok, false);
	assert.ok(!textMatches('Craft…', 'Crafting exceptional'), 'a short stem is not distinctive enough');
});

const clickFlow = (locators: WorkflowStep['locators'], start = '/faq') => workflow([
	step('OPEN_START_URL', { executionMethod: 'url_navigation', url: `${ORIGIN}${start}`, failurePolicy: { onFailure: 'ABORT', maxRetries: 0 } }),
	step('SAFE_INTERACTION', { executionMethod: 'element_click', locators, failurePolicy: { onFailure: 'SKIP_CAPABILITY', maxRetries: 0 } }),
]);
function scriptedPort(snapshots: string[]) {
	let i = 0;
	const calls: string[] = [];
	const port: ExecutorPort = {
		origin: ORIGIN,
		async navigate(url) { calls.push(`navigate ${url}`); return { ok: true, text: snapshots[0]! }; },
		async click(ref) { calls.push(`click ${ref}`); return { ok: true, text: snapshots.at(-1)! }; },
		async snapshot() { return snapshots[Math.min(i++, snapshots.length - 1)]!; },
		emit: () => {}, say: () => {}, escalate: () => {}, waitForSpeech: async () => {},
	};
	return { port, calls };
}

test('disclosure controls: a recorded button matches an explicitly named generic (<summary>), never an unnamed container', async () => {
	const faq = page('/faq', 'FAQ', [
		'- group [ref=e1]:',
		'  - generic "How long does a build take? +" [ref=e2]',
		'- group [ref=e3]:',
		'  - generic "Will there be hidden fees? +" [ref=e4]',
	]);
	const { port, calls } = scriptedPort([faq]);
	const report = await runWorkflow(clickFlow([{ strategy: 'role', role: 'button', value: 'How long does a build take? +' }]), port, new AbortController().signal);
	assert.ok(calls.includes('click e2'), JSON.stringify(report.failed));

	const container = page('/faq', 'FAQ', ['- generic [ref=e1]:', '  - text: How long does a build take? +']);
	const other = scriptedPort([container]);
	await runWorkflow(clickFlow([{ strategy: 'role', role: 'button', value: 'How long does a build take? +' }]), other.port, new AbortController().signal);
	assert.ok(!other.calls.some((c) => c.startsWith('click')), 'an unnamed generic container is never a click target');
});

test('custom controls are matched by accessible name, including ARIA labels and names built from content', async () => {
	const snap = page('/faq', 'FAQ', [
		'- button [expanded] [ref=e1] [cursor=pointer]:',
		'  - generic [ref=e2]: "01"',
		'  - heading "What is your typical project timeline?" [level=3] [ref=e3]',
		'- button "Close menu" [ref=e4] [cursor=pointer]',
	]);
	const { port, calls } = scriptedPort([snap]);
	await runWorkflow(clickFlow([{ strategy: 'role', role: 'button', value: '01 What is your typical project timeline?' }]), port, new AbortController().signal);
	assert.ok(calls.includes('click e1'));
	const aria = scriptedPort([snap]);
	await runWorkflow(clickFlow([{ strategy: 'role', role: 'button', value: 'Close menu' }]), aria.port, new AbortController().signal);
	assert.ok(aria.calls.includes('click e4'));
});

test('ambiguous elements are rejected, never guessed', async () => {
	const snap = page('/faq', 'FAQ', ['- link "Read more" [ref=e1]', '- link "Read more" [ref=e2]']);
	const { port, calls } = scriptedPort([snap]);
	const report = await runWorkflow(clickFlow([{ strategy: 'role', role: 'link', value: 'Read more' }]), port, new AbortController().signal);
	assert.ok(!calls.some((c) => c.startsWith('click')));
	assert.match(report.failed[0]?.reason ?? '', /exactly one/);
});

test('a missing element fails the step instead of clicking something similar', async () => {
	const snap = page('/faq', 'FAQ', ['- link "Pricing plans" [ref=e1]', '- button "Pricing" [ref=e2]']);
	const { port, calls } = scriptedPort([snap]);
	const report = await runWorkflow(clickFlow([{ strategy: 'role', role: 'link', value: 'Pricing' }]), port, new AbortController().signal);
	assert.ok(!calls.some((c) => c.startsWith('click')), 'neither a longer name nor another role is accepted');
	assert.match(report.failed[0]?.reason ?? '', /0 elements match/);
});

const assistance = (extra: Partial<Workflow['humanAssistance'][number]> = {}): Workflow['humanAssistance'][number] => ({
	escalationId: 'h1', objective: 'Navigate site sections', capability: { name: 'Navigate site sections', readiness: 'REQUIRES_VALIDATION' },
	reason: 'REQUIRES_VALIDATION', explanation: 'The destination was never reached.', question: null, suggestedExpertise: 'PRODUCT_SPECIALIST', ...extra,
});
const withAssistance = (a: Workflow['humanAssistance'][number]) => {
	const flow = productsFlow();
	const help = step('REQUEST_HUMAN_ASSISTANCE', { executable: false, capabilityNodeId: null, capabilityName: a.capability?.name ?? null, escalationId: a.escalationId });
	flow.steps.splice(flow.steps.length - 1, 0, help);
	flow.steps.forEach((s, i) => (s.sequence = i + 1));
	return { ...flow, humanAssistance: [a] };
};

test('an item that only could not be verified is reported as not shown, without paging a person', async () => {
	const { port, calls } = fakePort();
	const report = await runWorkflow(withAssistance(assistance()), port, new AbortController().signal);
	assert.ok(!calls.includes('escalate'), 'no colleague is requested for an unverifiable capability');
	assert.equal(report.escalations.length, 0);
	assert.deepEqual(report.failed.map((f) => f.capability), ['Navigate site sections']);
	assert.deepEqual(report.verified, ['View products'], 'the rest of the demo still runs');
});

test('a question the product data cannot answer still requests a person', async () => {
	const { port, calls } = fakePort();
	const asked = assistance({ capability: null, objective: 'Pricing for 50 users', reason: 'INSUFFICIENT_EVIDENCE', question: 'How much for 50 users?', suggestedExpertise: 'SALES' });
	const report = await runWorkflow(withAssistance(asked), port, new AbortController().signal);
	assert.ok(calls.includes('escalate'));
	assert.equal(report.escalations.length, 1);
	const business = assistance({ reason: 'BUSINESS_QUESTION' });
	const second = fakePort();
	await runWorkflow(withAssistance(business), second.port, new AbortController().signal);
	assert.ok(second.calls.includes('escalate'), 'business questions always go to a person');
});

test('a verified screen is scrolled while it is narrated, and never before it is verified', async () => {
	const { port } = fakePort();
	const tours: string[] = [];
	port.tour = async () => { tours.push('tour'); };
	await runWorkflow(productsFlow(), port, new AbortController().signal);
	assert.deepEqual(tours, ['tour']);
	const failing = fakePort();
	const notTours: string[] = [];
	failing.port.tour = async () => { notTours.push('tour'); };
	await runWorkflow(productsFlow(state('/products', ['Not on this page'])), failing.port, new AbortController().signal);
	assert.deepEqual(notTours, [], 'an unverified screen is not narrated or toured');
});

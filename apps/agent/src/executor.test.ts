import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkState, normalise, rejectWorkflow, runWorkflow, snapshotItems, type ExecutorPort, type WorkflowEvent } from './executor.ts';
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

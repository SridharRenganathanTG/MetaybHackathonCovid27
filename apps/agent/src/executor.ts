// Deterministic demonstration executor: runs a server-planned, server-validated workflow on the session's
// own browser (the one the prospect watches), one step at a time. No model decides anything and nothing is
// improvised (a model may only phrase narration, checked in narration.ts): steps are URL navigations to the product's own origin or clicks on an element that matches
// the step's recorded role and name exactly once. A capability is narrated only after its screen passed
// a state check (URL, title, headings and visible elements).
import type { Assistance, Workflow, WorkflowStep } from './discovery-client.ts';
import { pageUrlIn, riskyTarget } from './guards.ts';
import { evidenceOf, templateNarration } from './narration.ts';

const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);

/** Bounds for one workflow run, separate from (and instead of) the conversation turn's budget. */
export const EXEC_LIMITS = {
	maxSteps: num(process.env.WORKFLOW_EXEC_MAX_STEPS, 40),
	maxMs: num(process.env.WORKFLOW_EXEC_MAX_MS, 180_000),
	maxBrowserActions: num(process.env.WORKFLOW_EXEC_MAX_ACTIONS, 20),
	speechWaitMs: num(process.env.WORKFLOW_EXEC_SPEECH_WAIT_MS, 20_000),
	assertAttempts: 4,
	assertRetryMs: 400,
};

export type StepStatus = 'started' | 'passed' | 'failed' | 'skipped';
export type WorkflowEvent =
	| { type: 'workflow.step'; workflowId: string; stepId: string; sequence: number; stepType: WorkflowStep['type']; status: StepStatus; capabilityName: string | null; ms?: number; detail?: string }
	| { type: 'workflow.finished'; workflowId: string; outcome: ExecutionReport['outcome']; atStepId: string | null; verified: string[]; failed: string[]; skipped: string[]; escalations: number; ms: number };

/** What the executor may do. The session provides it; every browser call goes through the session's browser. */
export interface ExecutorPort {
	/** The product's origin: the only origin a step may open or land on. */
	origin: string;
	navigate(url: string): Promise<{ ok: boolean; text: string }>;
	click(ref: string, label: string): Promise<{ ok: boolean; text: string }>;
	/** Full page snapshot text, including "- Page URL:" and "- Page Title:". */
	snapshot(): Promise<string>;
	emit(event: WorkflowEvent): void;
	say(text: string, stepId: string): void;
	escalate(request: Assistance, stepId: string): void;
	/** Resolves once queued speech has been played (or right away when nothing is speaking). */
	waitForSpeech(signal: AbortSignal, maxMs: number): Promise<void>;
	/**
	 * Optional: a checked, specialist-style line for a verified step (see narration.ts). Undefined falls back
	 * to a plain line built from the verified screen. Called only after the step's screen passed its check.
	 */
	narrate?(step: WorkflowStep, signal: AbortSignal): Promise<string | undefined>;
}

export interface ExecutionReport {
	workflowId: string;
	outcome: 'completed' | 'interrupted' | 'aborted' | 'limit' | 'rejected';
	atStepId: string | null;
	/** Capabilities shown and verified on screen. */
	verified: string[];
	/** Capabilities that could not be shown, with why. */
	failed: { capability: string; reason: string }[];
	skipped: string[];
	escalations: Assistance[];
	stepsRun: number;
	browserActions: number;
	ms: number;
	rejection?: string;
}

// ── Snapshot parsing and state checks ──

export const normalise = (s: string) =>
	s.normalize('NFKC').replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').trim().toLowerCase();

export interface SnapshotItem { role: string; name: string; ref: string | null }

/** Role, accessible name and ref of every named node in a Playwright aria snapshot. */
export function snapshotItems(snapshot: string): SnapshotItem[] {
	const items: SnapshotItem[] = [];
	for (const line of snapshot.split('\n')) {
		const m = /^\s*- ([a-z]+) "((?:[^"\\]|\\.)*)"(.*)$/.exec(line);
		if (!m) continue;
		items.push({ role: m[1]!, name: m[2]!.replace(/\\"/g, '"'), ref: /\[ref=([A-Za-z0-9]+)\]/.exec(m[3]!)?.[1] ?? null });
	}
	return items;
}

const pathPattern = (path: string) =>
	new RegExp(`^${path.replace(/\/+$/, '').split('/').map((seg) => (seg === ':id' ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')}/?$`);

export interface StateCheck { ok: boolean; detail: string }

/** Does the current screen match the recorded state? URL and title alone are not enough: headings or elements must match too. */
export function checkState(snapshot: string, expected: NonNullable<WorkflowStep['expectedTargetState']>, origin: string): StateCheck {
	const url = pageUrlIn(snapshot);
	const title = /^- Page Title: (.*)$/m.exec(snapshot)?.[1] ?? '';
	let u: URL | undefined;
	try { u = url ? new URL(url) : undefined; } catch { u = undefined; }
	if (!u || u.origin !== origin) return { ok: false, detail: `on ${url ?? 'an unknown page'}, outside the product` };
	if (!pathPattern(expected.path).test(u.pathname)) return { ok: false, detail: `on ${u.pathname}, expected ${expected.path}` };
	if (expected.title && normalise(title) !== normalise(expected.title)) return { ok: false, detail: `title "${title}", expected "${expected.title}"` };
	if (expected.headings.length + expected.elements.length === 0) return { ok: false, detail: 'no recorded headings or elements to tell this screen apart' };
	const items = snapshotItems(snapshot);
	const present = (role: string, name: string) => items.some((i) => i.role === role && normalise(i.name) === normalise(name));
	const missingHeadings = expected.headings.filter((h) => !present('heading', h));
	if (missingHeadings.length) return { ok: false, detail: `missing heading "${missingHeadings[0]}"` };
	const foundElements = expected.elements.filter((e) => present(e.role, e.name)).length;
	if (expected.elements.length && foundElements < Math.ceil(expected.elements.length / 2)) {
		return { ok: false, detail: `${foundElements}/${expected.elements.length} expected elements visible` };
	}
	return { ok: true, detail: `${u.pathname}: ${expected.headings.length} heading(s), ${foundElements}/${expected.elements.length} element(s) matched` };
}

// ── Pre-flight validation (fail closed) ──

/** Why this workflow must not run, or undefined. The server validated it; this re-checks what the executor relies on. */
export function rejectWorkflow(workflow: Workflow, origin: string): string | undefined {
	if (!workflow.validation.valid) return 'the server marked the workflow invalid';
	if (workflow.steps.length > EXEC_LIMITS.maxSteps) return `more than ${EXEC_LIMITS.maxSteps} steps`;
	for (const step of workflow.steps) {
		if (!step.executable) {
			if (step.url || step.executionMethod) return `step ${step.sequence} is not executable but carries browser instructions`;
			continue;
		}
		if (step.type === 'ASSERT_STATE') {
			if (!step.expectedTargetState) return `step ${step.sequence} has no expected state`;
			continue;
		}
		if (step.risk && step.risk !== 'low') return `step ${step.sequence} is not low risk`;
		if (step.executionMethod === 'url_navigation') {
			let u: URL;
			try { u = new URL(step.url ?? ''); } catch { return `step ${step.sequence} has an invalid URL`; }
			if (!/^https?:$/.test(u.protocol) || u.origin !== origin || u.username || u.password) return `step ${step.sequence} leaves the product`;
		} else if (step.executionMethod === 'element_click') {
			if (!step.locators.some((l) => l.strategy === 'role' && l.role && l.value)) return `step ${step.sequence} has no role locator`;
		} else return `step ${step.sequence} has no execution method`;
	}
	return undefined;
}

// ── Run ──

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
	const t = setTimeout(resolve, ms);
	signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

/** Plain line from the verified screen only (never the capability's description, which the screen may not show). */
function narrationText(step: WorkflowStep) {
	const e = evidenceOf(step);
	return e ? templateNarration(e) : '';
}

export async function runWorkflow(workflow: Workflow, port: ExecutorPort, signal: AbortSignal, now: () => number = Date.now): Promise<ExecutionReport> {
	const started = now();
	const report: ExecutionReport = {
		workflowId: workflow.workflowId, outcome: 'completed', atStepId: null, verified: [], failed: [], skipped: [], escalations: [], stepsRun: 0, browserActions: 0, ms: 0,
	};
	const finish = () => {
		report.ms = now() - started;
		port.emit({
			type: 'workflow.finished', workflowId: workflow.workflowId, outcome: report.outcome, atStepId: report.atStepId, verified: report.verified,
			failed: report.failed.map((f) => f.capability), skipped: report.skipped, escalations: report.escalations.length, ms: report.ms,
		});
		return report;
	};

	const rejection = rejectWorkflow(workflow, port.origin);
	if (rejection) {
		report.outcome = 'rejected';
		report.rejection = rejection;
		return finish();
	}

	const verifiedCaps = new Set<string>();
	const narratedScreens = new Set<string>();
	const skippedCaps = new Set<string>();
	const failCapability = (step: WorkflowStep, reason: string) => {
		if (!step.capabilityNodeId || skippedCaps.has(step.capabilityNodeId)) return;
		skippedCaps.add(step.capabilityNodeId);
		verifiedCaps.delete(step.capabilityNodeId);
		report.verified = report.verified.filter((c) => c !== step.capabilityName);
		report.failed.push({ capability: step.capabilityName ?? 'this part', reason });
	};
	const event = (step: WorkflowStep, status: StepStatus, extra: { ms?: number; detail?: string } = {}) =>
		port.emit({ type: 'workflow.step', workflowId: workflow.workflowId, stepId: step.stepId, sequence: step.sequence, stepType: step.type, status, capabilityName: step.capabilityName, ...extra });

	const navigate = async (url: string): Promise<{ ok: boolean; detail: string }> => {
		report.browserActions++;
		const res = await port.navigate(url);
		const landed = pageUrlIn(res.text);
		if (landed) {
			try {
				if (new URL(landed).origin !== port.origin) return { ok: false, detail: `redirected outside the product (${new URL(landed).origin})` };
			} catch { return { ok: false, detail: 'landed on an unreadable URL' }; }
		}
		return { ok: res.ok, detail: res.ok ? `opened ${new URL(url).pathname}` : res.text.slice(0, 200) };
	};

	const click = async (step: WorkflowStep): Promise<{ ok: boolean; detail: string }> => {
		const locator = step.locators.find((l) => l.strategy === 'role' && l.role && l.value)!;
		const snapshot = await port.snapshot();
		const matches = snapshotItems(snapshot).filter((i) => i.role === locator.role && normalise(i.name) === normalise(locator.value) && i.ref);
		if (matches.length !== 1) return { ok: false, detail: `${matches.length} elements match ${locator.role} "${locator.value}"; clicking needs exactly one` };
		const target = matches[0]!;
		const risky = riskyTarget({ element: target.name, target: target.ref }, snapshot);
		if (risky) return { ok: false, detail: `refused: "${target.name}" looks state-changing` };
		report.browserActions++;
		const res = await port.click(target.ref!, target.name);
		const landed = pageUrlIn(res.text);
		if (landed && new URL(landed).origin !== port.origin) return { ok: false, detail: 'the click left the product' };
		return { ok: res.ok, detail: res.ok ? `clicked ${locator.role} "${target.name}"` : res.text.slice(0, 200) };
	};

	const assertState = async (step: WorkflowStep): Promise<{ ok: boolean; detail: string }> => {
		let last: StateCheck = { ok: false, detail: 'not checked' };
		for (let attempt = 0; attempt < EXEC_LIMITS.assertAttempts && !signal.aborted; attempt++) {
			if (attempt) await sleep(EXEC_LIMITS.assertRetryMs, signal);
			last = checkState(await port.snapshot(), step.expectedTargetState!, port.origin);
			if (last.ok) break;
		}
		return last;
	};

	const runStep = async (step: WorkflowStep): Promise<{ ok: boolean; detail: string; skipped?: boolean }> => {
		switch (step.type) {
			case 'OPEN_START_URL':
			case 'NAVIGATE':
			case 'SAFE_INTERACTION':
				if (report.browserActions >= EXEC_LIMITS.maxBrowserActions) return { ok: false, detail: 'browser action limit reached' };
				return step.executionMethod === 'url_navigation' ? navigate(step.url!) : click(step);
			case 'ASSERT_STATE': {
				const r = await assertState(step);
				if (r.ok && step.capabilityNodeId && !skippedCaps.has(step.capabilityNodeId)) verifiedCaps.add(step.capabilityNodeId);
				return r;
			}
			case 'EXPLAIN_CAPABILITY': {
				if (!step.capabilityNodeId || !verifiedCaps.has(step.capabilityNodeId)) return { ok: true, skipped: true, detail: 'not narrated: the screen was not verified' };
				// Two capabilities on one verified screen: it was already described, so say nothing new about it.
				const screen = step.expectedTargetState?.nodeId;
				if (screen && narratedScreens.has(screen)) {
					if (step.capabilityName && !report.verified.includes(step.capabilityName)) report.verified.push(step.capabilityName);
					return { ok: true, detail: 'verified; screen already narrated' };
				}
				if (screen) narratedScreens.add(screen);
				const text = (await port.narrate?.(step, signal).catch(() => undefined)) || narrationText(step);
				if (signal.aborted) return { ok: false, detail: 'interrupted before narration' };
				if (text) {
					port.say(text, step.stepId);
					await port.waitForSpeech(signal, EXEC_LIMITS.speechWaitMs);
				}
				if (step.capabilityName && !report.verified.includes(step.capabilityName)) report.verified.push(step.capabilityName);
				return { ok: true, detail: 'narrated after verification' };
			}
			case 'REQUEST_HUMAN_ASSISTANCE': {
				const request = workflow.humanAssistance.find((a) => a.escalationId === step.escalationId);
				if (!request) return { ok: false, detail: 'unknown escalation' };
				report.escalations.push(request);
				port.escalate(request, step.stepId);
				return { ok: true, detail: request.reason };
			}
			case 'COMPLETE':
				return { ok: true, detail: 'complete' };
		}
	};

	for (const step of workflow.steps) {
		if (signal.aborted) { report.outcome = 'interrupted'; report.atStepId = step.stepId; break; }
		if (report.stepsRun >= EXEC_LIMITS.maxSteps || now() - started > EXEC_LIMITS.maxMs) { report.outcome = 'limit'; report.atStepId = step.stepId; break; }
		if (step.capabilityNodeId && skippedCaps.has(step.capabilityNodeId) && step.type !== 'REQUEST_HUMAN_ASSISTANCE') {
			event(step, 'skipped', { detail: 'capability skipped after a failed step' });
			if (step.capabilityName && !report.skipped.includes(step.capabilityName)) report.skipped.push(step.capabilityName);
			continue;
		}
		report.stepsRun++;
		event(step, 'started');
		const t = now();
		let result = await runStep(step).catch((e: Error) => ({ ok: false, detail: e.message }));
		for (let retry = 0; !result.ok && retry < step.failurePolicy.maxRetries && !signal.aborted; retry++) {
			result = await runStep(step).catch((e: Error) => ({ ok: false, detail: e.message }));
		}
		if (result.ok) {
			event(step, 'skipped' in result && result.skipped ? 'skipped' : 'passed', { ms: now() - t, detail: result.detail });
			if (step.type === 'COMPLETE') break;
			continue;
		}
		event(step, 'failed', { ms: now() - t, detail: result.detail });
		if (signal.aborted) { report.outcome = 'interrupted'; report.atStepId = step.stepId; break; }
		switch (step.failurePolicy.onFailure) {
			case 'ABORT':
				report.outcome = 'aborted';
				report.atStepId = step.stepId;
				failCapability(step, result.detail);
				return finish();
			case 'RETRY_THEN_RESET':
				// Back to the workflow's start screen so the next capability begins from a known state.
				await navigate(workflow.steps.find((s) => s.type === 'OPEN_START_URL')?.url ?? port.origin).catch(() => undefined);
				failCapability(step, result.detail);
				break;
			case 'SKIP_CAPABILITY':
				failCapability(step, result.detail);
				break;
			case 'CONTINUE':
				break;
		}
	}
	return finish();
}

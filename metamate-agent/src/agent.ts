// The demo brain: one chat history per session, an OpenAI-compatible tool loop, any provider.
import OpenAI from 'openai';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { openBrowser, type Browser } from './browser.ts';
import type { joinCall } from './livekit.ts';
import { errInfo, log, logFile } from './log.ts';

const llm = new OpenAI({ baseURL: process.env.LLM_BASE_URL, apiKey: process.env.LLM_API_KEY, maxRetries: 5 });
const MODEL = process.env.LLM_MODEL!;
const MAX_STEPS = 15;
const MAX_EMPTY = 2;
const MAX_TOOL_CHARS = 20_000;
const SNAPSHOT = '### Snapshot';
// Headed browsers are watched by people: glide the cursor onto an element before acting on it.
const SHOW_CURSOR = process.env.BROWSER_HEADLESS !== 'true';
const CURSOR_MS = 500;
const TARGETED = new Set(['browser_click', 'browser_type', 'browser_select_option']);

const Department = z.enum(['sales', 'product', 'operations', 'business_analyst']);
const EscalateArgs = z.object({ department: Department, reason: z.string(), briefing: z.string() });

export interface AgentResponse {
	message: string;
	intent: 'question' | 'demonstrate_feature' | 'business_question';
	narration: string[];
	actions: { type: string; args: Record<string, unknown>; ok: boolean }[];
	requiresHuman: boolean;
	department?: z.infer<typeof Department>;
	reason?: string;
	briefing?: string;
	usage: { prompt: number; completion: number; cached: number; calls: number };
}

/** Live events for UIs that show the agent working (the final AgentResponse comes back separately). */
export type AgentEvent =
	| { type: 'say'; text: string }
	| { type: 'action'; name: string; args: Record<string, unknown>; ok: boolean; ms: number }
	| { type: 'escalate'; department: string; reason: string; briefing: string };
type Emit = (e: AgentEvent) => void;

const OWN_TOOLS: OpenAI.ChatCompletionTool[] = [
	{
		type: 'function',
		function: {
			name: 'say',
			description: 'Speak one short, natural sentence to the prospect on the call. Use before each visible action and to explain what is on screen.',
			parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
		},
	},
	{
		type: 'function',
		function: {
			name: 'escalate_to_human',
			description: 'Bring a human colleague into the call when the question needs one (pricing, contracts, custom or enterprise terms, security reviews, roadmap promises, or anything you cannot show on screen).',
			parameters: {
				type: 'object',
				properties: {
					department: { type: 'string', enum: Department.options },
					reason: { type: 'string', description: 'Why a human is needed, one sentence.' },
					briefing: { type: 'string', description: 'What the colleague should know before joining: who the prospect is, what was shown, what they asked.' },
				},
				required: ['department', 'reason', 'briefing'],
			},
		},
	},
];

const systemPrompt = (url: string, productMap?: unknown) => `You are MetaMate, giving a live product demo of ${url} to a prospect on a video call. They watch the browser you control.

Rules:
- Every browser action has a "say" field: fill it with one short spoken sentence about what you are doing, so narration and action happen together. Use the separate say() tool only to explain without acting.
- Only describe what is actually on screen. Never invent features; if you cannot find something, say so.
- To target an element, pass only its ref from the latest page snapshot, e.g. target: "e12" (not the whole snapshot line).
- Call escalate_to_human for pricing, discounts, contracts, custom or enterprise terms, security/compliance reviews, roadmap commitments, or anything you cannot demonstrate.
- To type into a field and submit it (e.g. add an item), use browser_type with submit: true.
- If the question only needs an explanation, just answer in plain text without any tool call.
- When the request is handled, reply in plain text with one short sentence to the prospect (no tool call). That ends your turn.
${productMap ? `\nKnown product pages:\n${JSON.stringify(productMap)}` : ''}`;

// Adds an optional 'say' field to a browser tool, so one model call both narrates and acts (half the round trips).
const withSay = (t: OpenAI.ChatCompletionTool): OpenAI.ChatCompletionTool => {
	if (t.type !== 'function') return t;
	const params = (t.function.parameters ?? { type: 'object', properties: {} }) as { properties?: Record<string, unknown> };
	return { ...t, function: { ...t.function, parameters: { ...params, properties: { ...params.properties, say: { type: 'string', description: 'One short sentence to say to the prospect while doing this.' } } } } };
};

export class DemoSession {
	readonly id = randomUUID();
	private browser!: Browser;
	private messages: OpenAI.ChatCompletionMessageParam[];
	private tools: OpenAI.ChatCompletionTool[] = [];
	busy = false;
	/** Set when the session was started with a LiveKit room. */
	call?: Awaited<ReturnType<typeof joinCall>>;

	get context() {
		return this.browser.context;
	}

	private constructor(url: string, productMap?: unknown) {
		this.messages = [{ role: 'system', content: systemPrompt(url, productMap) }];
	}

	static async start(url: string, productMap?: unknown) {
		const s = new DemoSession(url, productMap);
		log(s.id, 'session.start', { url, model: MODEL, baseURL: process.env.LLM_BASE_URL, logFile: logFile(s.id) }, { productMap });
		s.browser = await openBrowser();
		// Every action is followed by a fresh snapshot, so the model never needs to ask for one.
		s.tools = [...OWN_TOOLS, ...s.browser.tools.filter((t) => t.type === 'function' && t.function.name !== 'browser_snapshot').map(withSay)];
		const nav = await s.browser.call('browser_navigate', { url });
		log(s.id, nav.ok ? 'session.navigated' : 'session.navigate_failed', { ok: nav.ok, tools: s.tools.map((t) => t.type === 'function' && t.function.name) }, { text: nav.text, toolDefs: s.tools });
		if (!nav.ok) {
			await s.browser.close();
			throw new Error(`Could not open ${url}: ${nav.text.slice(0, 300)}`);
		}
		return s;
	}

	async close() {
		log(this.id, 'session.close');
		await this.call?.close().catch((err) => log(this.id, 'call.close_failed', errInfo(err)));
		return this.browser.close();
	}

	async ask(text: string, emit: Emit = () => {}): Promise<AgentResponse> {
		const started = Date.now();
		const res: AgentResponse = { message: '', intent: 'question', narration: [], actions: [], requiresHuman: false, usage: { prompt: 0, completion: 0, cached: 0, calls: 0 } };
		log(this.id, 'ask', { text });
		this.pushWithSnapshot({ role: 'user', content: text }, await this.snapshot());

		let step = 0;
		let empties = 0;
		for (; step < MAX_STEPS; step++) {
			const t = Date.now();
			const chars = JSON.stringify(this.messages).length;
			log(this.id, 'llm.request', { step, model: MODEL, messages: this.messages.length, chars }, { request: this.messages });
			let completion: OpenAI.ChatCompletion;
			try {
				completion = await llm.chat.completions.create({ model: MODEL, messages: this.messages, tools: this.tools });
			} catch (e) {
				log(this.id, 'llm.error', { step, ms: Date.now() - t, ...errInfo(e) });
				throw e;
			}
			const choice = completion.choices[0];
			const reply = choice?.message;
			const calls = (reply?.tool_calls ?? []).filter((c) => c.type === 'function');
			log(this.id, 'llm.response', {
				step, ms: Date.now() - t, finish: choice?.finish_reason, usage: completion.usage,
				content: reply?.content, toolCalls: calls.map((c) => ({ name: c.function.name, args: c.function.arguments })),
			}, { raw: completion });
			res.usage.calls++;
			res.usage.prompt += completion.usage?.prompt_tokens ?? 0;
			res.usage.completion += completion.usage?.completion_tokens ?? 0;
			res.usage.cached += completion.usage?.prompt_tokens_details?.cached_tokens ?? 0;
			// A model's native tool-call syntax showing up as text means the provider failed to parse it.
			if (reply?.content && /<\|/.test(reply.content)) log(this.id, 'llm.leaked_tool_call_failed', { step, content: reply.content.slice(0, 300) });

			// HTTP 200 with no text and no tool calls: seen on NVIDIA when its tool-call parser rejects the model's
			// output and drops it (tokens are billed). A provider fault, so retry like a 5xx, but fail loudly if it persists.
			if (!reply || (!calls.length && !reply.content?.trim())) {
				log(this.id, 'llm.empty', { step, emptyCount: ++empties, finish: choice?.finish_reason, usage: completion.usage, raw: reply });
				if (empties > MAX_EMPTY) throw new Error(`Model ${MODEL} returned ${empties} empty completions in a row; provider likely cannot parse its tool calls. Try another LLM_MODEL.`);
				continue;
			}
			empties = 0;
			this.messages.push(reply);
			// Plain text with no tool call is the answer and ends the turn.
			if (!calls.length) {
				res.message = reply.content!.trim();
				break;
			}
			if (reply.content?.trim()) {
				res.narration.push(reply.content.trim());
				emit({ type: 'say', text: reply.content.trim() });
			}

			for (const call of calls) {
				const content = await this.runTool(call.function.name, call.function.arguments, res, emit);
				this.messages.push({ role: 'tool', tool_call_id: call.id, content });
			}
		}
		if (step === MAX_STEPS) log(this.id, 'ask.step_limit', { steps: step });

		if (!res.message) res.message = res.narration.at(-1) ?? '';
		res.intent = res.requiresHuman ? 'business_question' : res.actions.some((a) => a.type !== 'say') ? 'demonstrate_feature' : 'question';
		log(this.id, 'ask.done', { ms: Date.now() - started, llmCalls: Math.min(step + 1, MAX_STEPS), response: res });
		return res;
	}

	private async runTool(name: string, rawArgs: string, res: AgentResponse, emit: Emit): Promise<string> {
		const t = Date.now();
		let args: Record<string, unknown>;
		try {
			args = JSON.parse(rawArgs || '{}');
		} catch {
			log(this.id, 'tool.bad_args', { name, rawArgs });
			return 'Error: arguments were not valid JSON. Try again.';
		}

		if (name === 'say') {
			res.narration.push(String(args.text ?? ''));
			log(this.id, 'tool.say', { text: args.text });
			emit({ type: 'say', text: String(args.text ?? '') });
			return 'said';
		}
		if (name === 'escalate_to_human') {
			if (res.requiresHuman) {
				log(this.id, 'tool.escalate_repeat_failed', { args });
				return 'Already escalated this turn; nobody was paged again. Now tell the prospect, in plain text, that a colleague is joining.';
			}
			const parsed = EscalateArgs.safeParse(args);
			if (!parsed.success) {
				log(this.id, 'tool.escalate_failed', { args, error: parsed.error.message });
				return `Error: ${parsed.error.message}`;
			}
			Object.assign(res, { requiresHuman: true, ...parsed.data });
			res.actions.push({ type: name, args, ok: true });
			log(this.id, 'tool.escalate', parsed.data);
			emit({ type: 'escalate', ...parsed.data });
			return `Done: a ${parsed.data.department} colleague has been paged. Now tell the prospect, in plain text, that a colleague is joining.`;
		}
		if (!this.browser.has(name)) {
			log(this.id, 'tool.unknown_failed', { name, args });
			return `Error: unknown tool ${name}`;
		}

		const { say, ...mcpArgs } = args; // 'say' is ours, not Playwright's
		args = mcpArgs;
		if (typeof say === 'string' && say.trim()) {
			res.narration.push(say.trim());
			log(this.id, 'tool.say', { text: say.trim(), with: name });
			emit({ type: 'say', text: say.trim() });
		}
		if (SHOW_CURSOR && TARGETED.has(name) && typeof args.target === 'string') {
			const hover = await this.browser.call('browser_hover', { target: args.target, element: args.element });
			if (!hover.ok) log(this.id, 'tool.hover_failed', { args, text: hover.text.slice(0, 300) });
			else await new Promise((r) => setTimeout(r, CURSOR_MS)); // let the cursor glide there before acting
		}
		const out = await this.browser.call(name, args);
		res.actions.push({ type: name, args, ok: out.ok });
		emit({ type: 'action', name, args, ok: out.ok, ms: Date.now() - t });
		log(this.id, out.ok ? 'tool.browser' : 'tool.browser_failed', { name, args, ok: out.ok, ms: Date.now() - t, result: out.ok ? out.text.slice(0, 200) : out.text }, { fullResult: out.text });
		const result = out.text.slice(0, MAX_TOOL_CHARS);
		return out.ok ? this.withSnapshot(result, await this.snapshot()) : result;
	}

	async snapshot() {
		const snap = await this.browser.call('browser_snapshot', {});
		if (!snap.ok) log(this.id, 'snapshot.failed', { text: snap.text.slice(0, 500) });
		if (snap.text.length > MAX_TOOL_CHARS) log(this.id, 'snapshot.truncated', { chars: snap.text.length, kept: MAX_TOOL_CHARS });
		return snap.text.slice(0, MAX_TOOL_CHARS);
	}

	// Only the newest page snapshot stays in history; older ones are dead weight for the model.
	private withSnapshot(result: string, snap: string) {
		for (const m of this.messages) {
			if (typeof m.content === 'string' && m.content.includes(SNAPSHOT)) {
				m.content = `${m.content.slice(0, m.content.indexOf(SNAPSHOT))}${SNAPSHOT}\n[old page snapshot omitted]`;
			}
		}
		return `${result}\n\nCurrent page:\n${snap}`;
	}

	private pushWithSnapshot(msg: { role: 'user'; content: string }, snap: string) {
		this.messages.push({ ...msg, content: this.withSnapshot(msg.content, snap) });
	}
}

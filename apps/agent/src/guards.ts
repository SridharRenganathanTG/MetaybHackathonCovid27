// Code-level guard rails. The prompt asks the model to behave; these make sure it can't misbehave anyway.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import OpenAI from 'openai';

// ── Navigation allowlist ──

/** Origins the agent may visit: the demo URL's plus any page in the crawler's product map. */
export function allowedOrigins(url: string, productMap?: unknown): Set<string> {
	const origins = new Set([new URL(url).origin]);
	const pages = (productMap as { pages?: { url?: string }[] } | undefined)?.pages ?? [];
	for (const p of pages) {
		try {
			if (p.url) origins.add(new URL(p.url, url).origin); // relative page URLs resolve against the demo URL
		} catch { /* malformed map entry: ignore */ }
	}
	return origins;
}

/**
 * Any website for now: the prospect can paste any product URL, so the origin allowlist is OFF by default.
 * Set AGENT_ALLOW_ANY_SITE=0 to keep the agent on the demo URL's origin (and the product map's) again.
 * Non-web schemes (file:, javascript:, chrome:…) stay blocked either way.
 */
export const ANY_SITE = process.env.AGENT_ALLOW_ANY_SITE !== '0';

/** True when `url` is not an http(s) page on an allowed origin (any origin while ANY_SITE is on). */
export function isOffsite(url: string, allowed: Set<string>, anySite: boolean = ANY_SITE): boolean {
	try {
		const u = new URL(url);
		if (!/^https?:$/.test(u.protocol)) return true;
		return anySite ? false : !allowed.has(u.origin);
	} catch {
		return true;
	}
}

/** The page URL Playwright MCP reports in a tool result ("- Page URL: ..."). */
export const pageUrlIn = (mcpText: string) => /^- Page URL: (\S+)/m.exec(mcpText)?.[1];

// ── Irreversible actions ──

// Matched on the element's label only, never on typed text, so typing "Buy milk" is fine but a "Buy now" button is not.
// Effects outside the demo (money, account, ending the session): never done.
const BLOCKED = /\b(pay|payment|purchase|checkout|check out|place order|buy now|(?:un)?subscribe|cancel (?:my |your |the )?(?:plan|subscription|account|order|membership)|log ?out|sign ?out|deactivate|transfer|send money|(?:change|reset) password|(?:close|delete) (?:my |your |the )?account)\b/i;
// Changes demo data: a real feature worth showing ("Clear completed"), but only once the prospect says yes.
const CONFIRM = /\b(delete|remove|destroy|clear|erase|discard|archive)\b/i;

/** True when the prospect's message is a plain go-ahead ("Yes, go ahead"), not a refusal ("yes, but don't"). */
export const isYes = (text: string) =>
	/^\W*(?:yes|yeah|yep|yup|sure|ok(?:ay)?|go ahead|do it|please do|confirm(?:ed)?|absolutely|go for it|of course)\b/i.test(text) &&
	!/\b(?:no|not|don'?t|never|cancel|stop|wait)\b/i.test(text);

/** Lowercase, spoken "at"/"dot" turned into symbols, all spaces gone: "Jane Doe at Acme dot com" -> "janedoe@acme.com". */
const squash = (s: string) => s.toLowerCase().replace(/\s+at\s+/g, '@').replace(/\s+dot\s+/g, '.').replace(/\s+/g, '');

/** True if the prospect gave this email address themselves, typed or spoken ("jane at acme dot com").
 *  Invites only go to an address the prospect said, never to one the model or a web page made up. */
export const heardEmail = (email: string, prospectSaid: string[]) => {
	const want = squash(email);
	return prospectSaid.some((t) => squash(t).includes(want));
};

// MetaMate's name, plus what speech-to-text makes of it ("Metadata", "Meta made").
const NAME = /\b(?:meta[\s-]?(?:mate|made|mates|data|met)|metta[\s-]?mate)\b/i;

/** In a call with several people: the request if this was said to MetaMate, else undefined.
 *  Just the name ("MetaMate?") is not a request yet: the rest usually follows as its own turn. */
export const addressedRequest = (text: string) => {
	if (!NAME.test(text)) return undefined;
	const rest = text.replace(NAME, '').replace(/[^\w\s']/g, ' ').trim();
	return rest.split(/\s+/).filter(Boolean).length >= 2 ? text : undefined;
};

/** The snapshot line for an element ref, e.g. `- button "Delete" [ref=e23]`. */
export const snapshotLine = (snapshot: string, ref: string) =>
	snapshot.split('\n').find((l) => l.includes(`[ref=${ref}]`))?.trim();

/**
 * Models often echo the snapshot syntax ("[ref=e8]", "ref=e8", "Add [ref=e8]"); reduce it to the bare ref.
 * Refs are "e8", or frame-prefixed like "f1e8" in newer Playwright MCP snapshots. The format check is only a
 * first filter: a ref is accepted only if it is on a line of the latest snapshot (snapshotLine).
 */
export const REF = /^[a-z]\w{0,15}$/i;
export const refOf = (target: string) => /\bref=([a-z]\w{0,15})\b/i.exec(target)?.[1] ?? target.trim();

/** If acting on this element is irreversible, the label that matched and whether it is never allowed or needs a yes. */
export function riskyTarget(args: Record<string, unknown>, snapshot: string): { label: string; kind: 'blocked' | 'confirm' } | undefined {
	const label = [args.element, typeof args.target === 'string' ? snapshotLine(snapshot, args.target) : '']
		.filter((s) => typeof s === 'string' && s).join(' | ');
	return BLOCKED.test(label) ? { label, kind: 'blocked' } : CONFIRM.test(label) ? { label, kind: 'confirm' } : undefined;
}

// ── Spoken output ──

/**
 * Everything the agent says is spoken by TTS and shown as captions, so strip what reads badly out loud:
 * markdown (bold, code, headings, bullets), link syntax, and full URLs (kept as just the host).
 */
export function speakable(text: string) {
	return text
		.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
		// Element refs ("(ref f4e20)", "[ref=e8]") mean nothing to a listener.
		.replace(/\s*[([]?\bref[\s=:]*(?:f\d+)?e\d+\b[)\]]?/gi, '')
		.replace(/https?:\/\/([^\s/)]+)[^\s)]*/g, (_, host: string) => host.replace(/^www\./, ''))
		.replace(/^\s*(?:#{1,6}\s+|[-*•]\s+|\d+[.)]\s+)/gm, '')
		.replace(/\*\*|__|\*|`/g, '')
		.replace(/\s*\n+\s*/g, ' ')
		.trim();
}

// ── Prompt-leak canary ──

// ── Access: one shared passcode for a public deployment ──

/** The header that carries DEMO_PASSCODE between the web app and the agent. */
export const PASSCODE_HEADER = 'x-demo-passcode';
const digest = (s: string) => createHash('sha256').update(s).digest();

/** True if no passcode is configured (local development), or the given one matches. Constant-time. */
export const passcodeOk = (given: unknown, expected = process.env.DEMO_PASSCODE) =>
	!expected || (typeof given === 'string' && timingSafeEqual(digest(given), digest(expected)));

/** A random marker placed in the system prompt; if it ever appears in output, the prompt leaked. */
export const newCanary = () => `MM-${randomBytes(5).toString('hex')}`;

// ── Input safety rail ──

const RAIL_MODEL = process.env.LLM_SAFETY_MODEL ?? 'nvidia/nemotron-3.5-content-safety';
const RAIL_TIMEOUT_MS = 2000;
// Created on first use, so the pure guards above can be imported (and tested) without an API key.
let rail: OpenAI | undefined;

/**
 * Classifies the user's message as safe/unsafe (jailbreaks, abuse). Advisory only: it also flags real
 * business asks (discounts, deletes), so callers must not block on it. 'unknown' on error or timeout.
 */
export async function checkInput(text: string, signal?: AbortSignal): Promise<{ verdict: 'safe' | 'unsafe' | 'unknown'; raw?: string; error?: string }> {
	try {
		// Its own provider is optional: the safety model can stay on NVIDIA while the agent runs elsewhere.
		rail ??= new OpenAI({
			baseURL: process.env.LLM_SAFETY_BASE_URL ?? process.env.LLM_BASE_URL,
			apiKey: process.env.LLM_SAFETY_API_KEY ?? process.env.LLM_API_KEY,
			timeout: RAIL_TIMEOUT_MS,
			maxRetries: 0,
		});
		const r = await rail.chat.completions.create({ model: RAIL_MODEL, messages: [{ role: 'user', content: text }], max_tokens: 30 }, { signal });
		const raw = r.choices[0]?.message.content ?? '';
		const verdict = /user safety:\s*unsafe/i.test(raw) ? 'unsafe' : /user safety:\s*safe/i.test(raw) ? 'safe' : 'unknown';
		return { verdict, raw };
	} catch (e) {
		return { verdict: 'unknown', error: (e as Error).message };
	}
}

/** A sentence saying a person has joined, is joining or is on the way. */
const JOIN_CLAIM = /\b(?:(?:is|are|will be)\s+(?:now\s+)?(?:joining|on (?:their|his|her|the|its) way|coming (?:in|over|to join))|(?:'s|'re)\s+(?:now\s+)?(?:joining|on (?:their|his|her|the|its) way)|(?:has|have|'s|'ve)\s+(?:now\s+|just\s+)?joined|will\s+(?:now\s+)?join|joining\s+(?:us|the call|now|shortly|in a moment))\b/i;
const JOIN_CLAIM_REPLACEMENT = "I've asked a colleague to follow up on this.";

/**
 * No collaboration service confirms that anyone joins a call, so MetaMate may never say a person has
 * joined or is joining. Each such sentence becomes one honest line (said once).
 */
export function withoutJoinClaims(text: string): string {
	if (!JOIN_CLAIM.test(text)) return text;
	const sentences = text.match(/[^.!?]+[.!?]*\s*/g) ?? [text];
	let replaced = false;
	const kept = sentences.filter((s) => {
		if (!JOIN_CLAIM.test(s)) return true;
		if (replaced) return false;
		replaced = true;
		return true;
	});
	return kept.map((s) => (JOIN_CLAIM.test(s) ? `${JOIN_CLAIM_REPLACEMENT} ` : s)).join('').trim();
}
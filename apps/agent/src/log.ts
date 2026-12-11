// JSON-lines logging. Detail goes to logs/<session>.jsonl; the console gets a trimmed copy.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const DIR = process.env.LOG_DIR ?? 'logs';
const CONSOLE_MAX = Number(process.env.LOG_CONSOLE_MAX ?? 600);
// Prompts, page snapshots, transcripts and replies can carry personal or confidential data. They are only
// written when LOG_FULL=1 (local debugging); by default they are replaced by their length.
const FULL = process.env.LOG_FULL === '1';
const SENSITIVE = new Set(['text', 'transcript', 'content', 'toolCalls', 'request', 'raw', 'response', 'message', 'narration', 'briefing', 'rawArgs', 'result', 'fullResult', 'productMap', 'stack']);
mkdirSync(DIR, { recursive: true });

export const logFile = (session: string) => join(DIR, `${session}.jsonl`);

const redact = (data: Record<string, unknown>) => {
	if (FULL) return data;
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(data)) {
		if (!SENSITIVE.has(k) || v === undefined || v === null) out[k] = v;
		else out[k] = `[redacted ${typeof v === 'string' ? v.length : JSON.stringify(v).length} chars]`;
	}
	return out;
};

/** `data` goes to console and file; `fileOnly` (big payloads like full prompts) only to the file, and only with LOG_FULL=1. */
// shortcut: files grow unbounded and are written synchronously; fine for a POC, swap for pino + rotation before real traffic.
export function log(session: string, event: string, data: Record<string, unknown> = {}, fileOnly: Record<string, unknown> = {}) {
	const entry = { t: new Date().toISOString(), session, event, ...redact(data) };
	const line = JSON.stringify(entry);
	appendFileSync(logFile(session), `${JSON.stringify(FULL ? { ...entry, ...fileOnly } : entry)}\n`);
	const out = line.length > CONSOLE_MAX ? `${line.slice(0, CONSOLE_MAX)}…` : line;
	(/error|fail|empty|limit/.test(event) ? console.error : console.log)(out);
}

export const errInfo = (e: any) => ({ error: e?.message ?? String(e), status: e?.status, code: e?.code, body: e?.error });

// JSON-lines logging. Full detail goes to logs/<session>.jsonl; the console gets a trimmed copy.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const DIR = process.env.LOG_DIR ?? 'logs';
const CONSOLE_MAX = Number(process.env.LOG_CONSOLE_MAX ?? 600);
mkdirSync(DIR, { recursive: true });

export const logFile = (session: string) => join(DIR, `${session}.jsonl`);

/** `data` goes to console and file; `fileOnly` (big payloads like full prompts) only to the file. */
// shortcut: files grow unbounded and are written synchronously; fine for a POC, swap for pino + rotation before real traffic.
export function log(session: string, event: string, data: Record<string, unknown> = {}, fileOnly: Record<string, unknown> = {}) {
	const entry = { t: new Date().toISOString(), session, event, ...data };
	const line = JSON.stringify(entry);
	appendFileSync(logFile(session), `${JSON.stringify({ ...entry, ...fileOnly })}\n`);
	const out = line.length > CONSOLE_MAX ? `${line.slice(0, CONSOLE_MAX)}…` : line;
	(/error|fail|empty|limit/.test(event) ? console.error : console.log)(out);
}

export const errInfo = (e: any) => ({ error: e?.message ?? String(e), status: e?.status, code: e?.code, body: e?.error });

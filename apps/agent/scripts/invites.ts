// The colleague-invite log (logs/invites.jsonl), one line per step, newest last: was the invite sent, how,
// to how many people, did it fail and why, and how long until the colleague joined.
// Usage: npm run invites            (the last 50 steps)
//        npm run invites -- 200     (the last 200)
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const file = join(process.env.LOG_DIR ?? 'logs', 'invites.jsonl');
const count = Number(process.argv[2] ?? 50);
if (!existsSync(file)) {
	console.log(`No invites yet (${file} does not exist).`);
	process.exit(0);
}
const secs = (ms?: number) => (ms === undefined ? '' : `${(ms / 1000).toFixed(1)} s`);
const lines = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).slice(-count);
for (const raw of lines) {
	try {
		const e = JSON.parse(raw);
		const when = new Date(e.t).toLocaleString();
		const what =
			e.status === 'sent' ? `sent via ${e.via} to ${e.to?.length ?? 0} (${secs(e.ms)})`
			: e.status === 'joined' ? `${e.expert} joined after ${secs(e.waitedMs)}`
			: e.status === 'left' || e.status === 'handed_back' ? `${e.expert ?? 'expert'} ${e.status === 'left' ? 'left' : 'handed back'} after ${secs(e.ms)}`
			: e.status;
		console.log(`${when}  ${String(e.department).padEnd(16)} ${what}${e.reason ? `  - ${e.reason}` : ''}`);
		console.log(`    session ${e.session}  escalation ${e.escalationId ?? '-'}${e.link ? `  link ${e.link}` : ''}`);
	} catch {
		// skip a partial line
	}
}

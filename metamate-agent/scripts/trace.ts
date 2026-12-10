// Readable step-by-step trace of a session log. Usage: npm run trace [-- <session-id-prefix>]  (default: newest)
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const DIR = process.env.LOG_DIR ?? 'logs';
const files = readdirSync(DIR).filter((f) => f.endsWith('.jsonl') && f !== 'server.jsonl');
const prefix = process.argv[2];
const file = prefix
	? files.find((f) => f.startsWith(prefix))
	: files.sort((a, b) => statSync(join(DIR, b)).mtimeMs - statSync(join(DIR, a)).mtimeMs)[0];
if (!file) throw new Error(`No session log${prefix ? ` matching ${prefix}` : ''} in ${DIR}/`);

const short = (v: unknown, n = 160) => {
	const s = typeof v === 'string' ? v : JSON.stringify(v);
	return s && s.length > n ? `${s.slice(0, n)}…` : s;
};

console.log(`# ${file}`);
for (const line of readFileSync(join(DIR, file), 'utf8').trim().split('\n')) {
	const e = JSON.parse(line);
	const time = e.t.slice(11, 19);
	switch (e.event) {
		case 'session.start': console.log(`${time} START ${e.url} model=${e.model}`); break;
		case 'ask': console.log(`\n${time} ASK  ${e.text}`); break;
		case 'llm.response':
			console.log(`${time}   llm#${e.step} ${e.ms}ms finish=${e.finish} tokens=${e.usage?.prompt_tokens}/${e.usage?.completion_tokens}`
				+ (e.toolCalls.length ? ` calls=${e.toolCalls.map((c: any) => `${c.name}(${short(c.args, 80)})`).join(', ')}` : '')
				+ (e.content ? ` text=${short(e.content)}` : ''));
			break;
		case 'ask.done': console.log(`${time} DONE ${e.ms}ms llmCalls=${e.response.usage?.calls} intent=${e.response.intent} human=${e.response.requiresHuman} -> ${short(e.response.message)}`); break;
		case 'tool.browser': console.log(`${time}     -> ${e.name} ok ${e.ms}ms`); break;
		case 'tool.say': case 'tool.escalate': case 'session.navigated': case 'session.close': case 'llm.request': case 'http': break;
		default: console.log(`${time} !! ${e.event} ${short({ ...e, t: undefined, session: undefined, event: undefined }, 300)}`);
	}
}

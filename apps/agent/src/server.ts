import express from 'express';
import { z } from 'zod';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { DemoSession } from './agent.ts';
import { joinCall } from './livekit.ts';
import { bookingConfig, PUBLIC_WEB_URL } from './calendar.ts';
import { attachVoice } from './voice.ts';
import { watchScreen } from './screencast.ts';
import { errInfo, log } from './log.ts';
import { PASSCODE_HEADER, passcodeOk } from './guards.ts';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { readFileSync } from 'node:fs';

// Diagnostics: everything (Deepgram sockets, TTS, LLM calls, LiveKit frames) shares this one thread.
// If it stalls, the agent looks frozen and deaf, so log any 5s window whose worst stall tops 100ms.
const loopDelay = monitorEventLoopDelay({ resolution: 10 });
loopDelay.enable();
setInterval(() => {
	const maxMs = Math.round(loopDelay.max / 1e6);
	if (maxMs > 100) {
		const mem = process.memoryUsage(); // MB; rss/external/arrayBuffers climbing with the lag = GC pressure from frames
		const mb = (n: number) => Math.round(n / 1048576);
		log('server', 'perf.loop_lag', {
			maxMs, p99Ms: Math.round(loopDelay.percentile(99) / 1e6), meanMs: Math.round(loopDelay.mean / 1e6), sessions: sessions.size,
			rssMb: mb(mem.rss), heapMb: mb(mem.heapUsed), externalMb: mb(mem.external), arrayBuffersMb: mb(mem.arrayBuffers),
		});
	}
	loopDelay.reset();
}, 5000).unref();

// shortcut: sessions live in memory on this machine (one headed browser each); move to a worker registry if we scale past one box.
const sessions = new Map<string, DemoSession>();

// Log under the session's file only for known ids; a raw URL segment must never become a file path.
const logId = (req: express.Request) => {
	const id = /^\/sessions\/([^/]+)/.exec(req.path)?.[1];
	return id && sessions.has(id) ? id : 'server';
};

const StartBody = z.object({
	url: z.url({ protocol: /^https?$/ }),
	productMap: z.unknown().optional(),
	// LiveKit room to join: the browser is screen-shared there and the call chat drives the agent.
	room: z.string().regex(/^[\w-]{1,64}$/).optional(),
});
const MessageBody = z.object({ text: z.string().trim().min(1).max(2000) });

const app = express();
app.use(express.json({ limit: '1mb' }));
// Agent console for watching and chatting with the agent: open http://localhost:PORT/
// Not served once DEMO_PASSCODE is set (a public deployment): it would be an open door around the passcode.
if (!process.env.DEMO_PASSCODE) app.use(express.static(join(dirname(fileURLToPath(import.meta.url)), '..', 'public')));
// Container memory (cgroup v2, Linux only): usedMB is what the processes really hold; cacheMB is file cache
// the kernel frees on demand, which hosting dashboards count as "memory" too.
const memory = () => {
	try {
		const stat = Object.fromEntries(readFileSync('/sys/fs/cgroup/memory.stat', 'utf8').trim().split('\n').map((l) => l.split(' ')));
		return { usedMB: Math.round(Number(stat.anon) / 2 ** 20), cacheMB: Math.round(Number(stat.file) / 2 ** 20) };
	} catch {
		return undefined;
	}
};
// booking: on/off flags only (no addresses or ids), so a live deploy's invite setup can be checked from a browser.
app.get('/health', (_req, res) => {
	const b = bookingConfig();
	res.json({ ok: true, sessions: sessions.size, memory: memory(), booking: { calendar: b.calendar, email: b.email, teamInvites: b.teamInvites, publicWebUrl: b.publicWebUrl } });
});
// Once at startup: what booking and team invites will use, so a missing variable shows up before the first call.
log('server', 'booking.config', bookingConfig());

// Starting a session and briefs need the passcode (sent by the web app's server). Everything under
// /sessions/<id> needs the session id instead: a random UUID only the page that started it knows.
const needPasscode: express.RequestHandler = (req, res, next) =>
	passcodeOk(req.get(PASSCODE_HEADER)) ? next() : void res.status(401).json({ error: 'Passcode required' });
app.use((req, res, next) => {
	const t = Date.now();
	res.on('finish', () => log(logId(req), res.statusCode >= 400 ? 'http.failed' : 'http', { method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - t }));
	next();
});

// Expert briefs, keyed by the call's id. Kept here because the agent is the one long-lived process: the web
// app may run as serverless functions that share no memory.
const briefs = new Map<string, unknown>();
const BriefId = z.string().regex(/^[\w-]{1,64}$/);
app.post('/briefs/:id', needPasscode, (req, res) => {
	const id = BriefId.safeParse(req.params.id);
	if (!id.success || JSON.stringify(req.body ?? null).length > 20_000) return void res.status(400).json({ error: 'Bad brief' });
	if (briefs.size >= 500) briefs.delete(briefs.keys().next().value!);
	briefs.set(id.data, req.body);
	res.status(201).json(req.body);
});
app.get('/briefs/:id', needPasscode, (req, res) => {
	const brief = briefs.get(req.params.id);
	return void (brief ? res.json(brief) : res.status(404).json({ error: 'No brief yet' }));
});

app.post('/sessions', needPasscode, async (req, res) => {
	const body = StartBody.safeParse(req.body);
	if (!body.success) return res.status(400).json({ error: z.prettifyError(body.error) });
	const session = await DemoSession.start(body.data.url, body.data.productMap);
	sessions.set(session.id, session);
	// The web app names rooms demo-<its session id>, and its join page is /join/<that id>.
	if (body.data.room?.startsWith('demo-')) session.joinLink = `${PUBLIC_WEB_URL}/join/${body.data.room.slice('demo-'.length)}`;
	log(session.id, 'call.join_link', { room: body.data.room, joinLink: session.joinLink ?? null });
	if (body.data.room) {
		try {
			session.call = await joinCall(session.id, body.data.room, () => session.cdpPort, (text, from) => void chatTurn(session, text, from));
			log(session.id, 'call.joined', { room: body.data.room });
		} catch (err) {
			log(session.id, 'call.join_failed', { room: body.data.room, ...errInfo(err) });
			sessions.delete(session.id);
			await session.close();
			return res.status(502).json({ error: (err as Error).message });
		}
	}
	// A page that never opens its voice socket (closed early, crashed) would keep this Chrome forever.
	setTimeout(() => {
		if (voiceClients.has(session.id) || sessions.get(session.id) !== session) return;
		log(session.id, 'session.never_connected', { waitedMs: UNOPENED_MS });
		sessions.delete(session.id);
		void session.close().catch((err) => log(session.id, 'session.close_failed', errInfo(err)));
	}, UNOPENED_MS);
	res.status(201).json({ sessionId: session.id, model: process.env.LLM_MODEL });
});

// A chat message in the call is a turn like POST /messages; progress and the answer go back to the chat.
async function chatTurn(session: DemoSession, text: string, from: string) {
	const call = session.call!;
	const say = (t: string) => call.say(t).catch((err) => log(session.id, 'call.say_failed', errInfo(err)));
	log(session.id, 'call.chat', { from, text: text.slice(0, 2000) });
	const body = MessageBody.safeParse({ text });
	if (!body.success) return say('Please keep instructions under 2000 characters.');
	text = body.data.text;
	// Like POST /messages, a new chat message interrupts the turn in progress (barge-in).
	try {
		const r = await session.ask(text, (e) => {
			if (e.type === 'say' && !e.filler) void say(e.text);
			if (e.type === 'escalate') void say(`Bringing in a ${e.department} colleague: ${e.reason}${e.joinLink ? `\nJoin the call: ${e.joinLink}` : ''}`);
			if (e.type === 'meeting') void say(`Follow-up call booked for ${e.start}; the invite went to ${e.email}.${e.meetLink ? ` Meet link: ${e.meetLink}` : ''}`);
		});
		if (r.stopped !== 'interrupted' && r.message && r.message !== r.narration.at(-1)) await say(r.message);
	} catch (err) {
		log(session.id, 'call.chat_failed', errInfo(err));
		await say(`Sorry, something went wrong: ${(err as Error).message}`);
	}
}

app.post('/sessions/:id/messages', async (req, res) => {
	const session = sessions.get(req.params.id);
	if (!session) return res.status(404).json({ error: 'No such session' });
	const body = MessageBody.safeParse(req.body);
	if (!body.success) return res.status(400).json({ error: z.prettifyError(body.error) });
	// A new message interrupts the turn in progress (barge-in); the interrupted request gets stopped: 'interrupted'.
	if (req.query.stream === undefined) return res.json(await session.ask(body.data.text));

	// ?stream=1: newline-delimited JSON, one AgentEvent per line as it happens, then a final 'done' line.
	res.type('application/x-ndjson');
	const send = (e: object) => res.write(`${JSON.stringify(e)}\n`);
	const t = Date.now();
	try {
		const response = await session.ask(body.data.text, send);
		send({ type: 'done', response, usage: response.usage, ms: Date.now() - t });
	} catch (err) {
		// Headers are already sent, so the error travels in the stream; it is logged like any other failure.
		log(session.id, 'http.stream_error', { path: req.path, ...errInfo(err) }, { stack: (err as Error).stack });
		send({ type: 'error', error: (err as Error).message });
	}
	res.end();
});

app.delete('/sessions/:id', async (req, res) => {
	const session = sessions.get(req.params.id);
	if (!session) return res.status(404).json({ error: 'No such session' });
	sessions.delete(req.params.id);
	await session.close();
	res.status(204).end();
});

app.use((err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
	log(logId(req), 'http.error', { method: req.method, path: req.path, ...errInfo(err) }, { stack: err.stack });
	res.status(500).json({ error: err.message });
});

// AGENT_PORT (shared apps/.env), else PORT; 4100 so it never clashes with apps/api on 4000.
const port = Number(process.env.AGENT_PORT ?? process.env.PORT ?? 4100);
// Express 5 hands listen errors (e.g. port in use) to this callback instead of throwing.
const server = app.listen(port, (err) => {
	if (err) throw err;
	console.log(`MetaMate agent on http://localhost:${port} (model: ${process.env.LLM_MODEL})`);
});

// Voice: one WebSocket per session at /sessions/:id/voice (see voice.ts for the protocol).
const wss = new WebSocketServer({ noServer: true });
// A page that closes or reloads without "End call" would leave its Chrome, screencast and LiveKit publisher
// running forever, slowing every other call. End a session once no page has been connected for this long.
const ABANDONED_MS = 60_000;
const UNOPENED_MS = 30_000;
const voiceClients = new Map<string, { open: number; reap?: NodeJS.Timeout }>();
server.on('upgrade', (req, socket, head) => {
	const id = /^\/sessions\/([^/]+)\/voice$/.exec(new URL(req.url ?? '', 'http://x').pathname)?.[1];
	const session = id && sessions.get(id);
	if (!session) {
		socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
		return;
	}
	wss.handleUpgrade(req, socket, head, (ws) => {
		const c = voiceClients.get(session.id) ?? { open: 0 };
		voiceClients.set(session.id, c);
		clearTimeout(c.reap);
		c.open++;
		// Skip frames while the console is behind (slow link), so the view stays live instead of lagging.
		// In a LiveKit call the page shows the video track and only needs these frames until it plays: 1 fps is enough.
		const stop = watchScreen(
			() => session.cdpPort,
			(data) => ws.readyState === ws.OPEN && ws.bufferedAmount < 1_000_000 && ws.send(JSON.stringify({ type: 'frame', data })),
			session.call ? 1000 : 0,
		);
		ws.on('close', () => {
			stop();
			if (--c.open) return;
			c.reap = setTimeout(() => {
				voiceClients.delete(session.id);
				if (sessions.get(session.id) !== session) return; // already ended
				log(session.id, 'session.abandoned', { idleMs: ABANDONED_MS });
				sessions.delete(session.id);
				void session.close().catch((err) => log(session.id, 'session.close_failed', errInfo(err)));
			}, ABANDONED_MS);
		});
		attachVoice(ws, session);
	});
});

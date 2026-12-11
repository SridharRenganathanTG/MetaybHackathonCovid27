import express from 'express';
import { z } from 'zod';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { DemoSession, type GraphContext } from './agent.ts';
import { discovery, DiscoveryApiError } from './discovery-client.ts';
import { joinCall } from './livekit.ts';
import { AVAILABILITY_CALENDAR_ID, bookingConfig, calendarEnabled, freeBusy, PUBLIC_WEB_URL, TIME_ZONE } from './calendar.ts';
import { attachVoice } from './voice.ts';
import { watchScreen } from './screencast.ts';
import { errInfo, log } from './log.ts';
import { logInvite } from './invites.ts';
import { createEscalation, dropEscalations, escalationOfIdentity, findEscalation, getEscalation, openEscalations } from './escalations.ts';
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
// Per-session secret handed to the page that started it: required for its voice socket and to end it.
const sessionTokens = new Map<string, string>();
// LiveKit room of each session that joined one (the web app asks for it before letting the prospect publish audio).
const sessionRooms = new Map<string, string>();
const WEB_URL = process.env.WEB_URL ?? 'http://localhost:3000';

// ── Access control ──
// Server-to-server callers (the web app's API routes) present AGENT_SERVICE_SECRET. Browsers never see it;
// they only get the token of their own session. Without a secret configured the agent refuses to start in
// production and warns in development.
const SECRET = process.env.AGENT_SERVICE_SECRET ?? '';
if (!SECRET && process.env.NODE_ENV === 'production') throw new Error('AGENT_SERVICE_SECRET must be set in production');
if (!SECRET) console.warn('[agent] AGENT_SERVICE_SECRET is not set: the agent API is unauthenticated (development only).');
const sameSecret = (given: string | undefined, expected: string) => {
	const a = Buffer.from(given ?? '');
	const b = Buffer.from(expected);
	return a.length === b.length && timingSafeEqual(a, b);
};
const requireService: express.RequestHandler = (req, res, next) => {
	if (SECRET && !sameSecret(req.get('x-agent-secret'), SECRET)) return void res.status(401).json({ error: 'Unauthorised' });
	next();
};
const ownsSession = (id: string, token: string | undefined | null) => {
	const expected = sessionTokens.get(id);
	return !!expected && sameSecret(token ?? undefined, expected);
};

// ── Bounded lifetime: every session holds a browser, so cap them and reap idle or old ones ──
const num = (v: string | undefined, d: number) => (v && Number(v) > 0 ? Number(v) : d);
const MAX_SESSIONS = num(process.env.AGENT_MAX_SESSIONS, 4);
const IDLE_MS = num(process.env.AGENT_SESSION_IDLE_MS, 10 * 60_000);
const MAX_AGE_MS = num(process.env.AGENT_SESSION_MAX_MS, 60 * 60_000);

async function endSession(id: string, why: string) {
	const session = sessions.get(id);
	if (!session) return;
	sessions.delete(id);
	sessionTokens.delete(id);
	sessionRooms.delete(id);
	dropEscalations(id);
	voiceSockets.delete(id);
	clearTimeout(orphanTimers.get(id));
	orphanTimers.delete(id);
	log(id, 'session.ended', { why });
	await session.close().catch((err) => log(id, 'session.close_failed', errInfo(err)));
	await revokeEgress(id, session.graph);
}

/** The session's egress credential dies with it (it also expires on its own). */
async function revokeEgress(id: string, graph: GraphContext | undefined) {
	if (!graph?.egress) return;
	await discovery.revokeEgressCredential(graph.egress.username)
		.then((r) => log(id, 'egress.revoked', { revoked: r.revoked }))
		.catch((err) => log(id, 'egress.revoke_failed', { code: (err as DiscoveryApiError).code }));
}
setInterval(() => {
	const now = Date.now();
	for (const [id, s] of sessions) {
		if (now - s.createdAt > MAX_AGE_MS) void endSession(id, 'max_age');
		else if (!s.busy && now - s.lastActivity > IDLE_MS) void endSession(id, 'idle');
	}
}, 30_000).unref();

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
	// Graph mode: a Product Capability Graph prepared by the discovery API. Its entry URL replaces `url`.
	graphId: z.uuid().optional(),
});
const MessageBody = z.object({ text: z.string().trim().min(1).max(2000) });

const app = express();
app.use(express.json({ limit: '1mb' }));
// Agent console for watching and chatting with the agent (http://localhost:PORT/). It talks to the API
// without credentials, so it is only served when explicitly enabled for local debugging, and never once
// DEMO_PASSCODE is set (a public deployment): it would be an open door around the passcode.
if (process.env.AGENT_CONSOLE === '1' && !process.env.DEMO_PASSCODE) app.use(express.static(join(dirname(fileURLToPath(import.meta.url)), '..', 'public')));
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

// Starting a session and briefs also need the shared passcode of a public deployment (sent by the web app's
// server), on top of the service secret. Everything under /sessions/<id> also needs that session's token.
const needPasscode: express.RequestHandler = (req, res, next) =>
	passcodeOk(req.get(PASSCODE_HEADER)) ? next() : void res.status(401).json({ error: 'Passcode required' });
app.use((req, res, next) => {
	const t = Date.now();
	res.on('finish', () => log(logId(req), res.statusCode >= 400 ? 'http.failed' : 'http', { method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - t }));
	next();
});
app.use('/sessions', requireService);
app.use('/escalations', requireService);
app.use('/briefs', requireService);
app.use('/availability', requireService);

/** The graph's product and entry URL, from the discovery API (server-owned, never from the client). */
async function graphContext(graphId: string): Promise<GraphContext> {
	const graph = await discovery.graph(graphId);
	const origin = new URL(graph.product.origin).origin;
	const { category, businessPurpose, audience } = graph.product;
	// Phase 8: a host authorised only for the preparation session needs this session's own egress credential.
	const { credential } = await discovery.egressCredential(graphId);
	// A product prepared behind a login: the demo signs in on screen with the same demo account. An API without
	// sign-in support (404) means there is nothing to sign in with.
	const signIn = await discovery
		.signInCredential(graphId)
		.then((r) => r.credential)
		.catch((err: DiscoveryApiError) => {
			if (err?.status === 404) return null;
			throw err;
		});
	return {
		...(credential ? { egress: credential } : {}),
		...(signIn ? { signIn } : {}),
		graphId,
		productName: graph.product.displayName,
		// What the analysis inferred the product is for, from the explored site; the only basis for describing it.
		summary: { category, businessPurpose, audience: audience.slice(0, 5) },
		origin,
		entryUrl: new URL(graph.product.entryPath, origin).href,
	};
}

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

// The team's busy times, for the admin's availability grid. Read-only; same checks as briefs.
const AvailabilityQuery = z
	.object({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }) })
	.refine((q) => Date.parse(q.to) > Date.parse(q.from) && Date.parse(q.to) - Date.parse(q.from) <= 31 * 86_400_000, 'Range must be 1 day to 31 days');
const BusyReply = z.object({ calendars: z.record(z.string(), z.object({ busy: z.array(z.object({ start: z.string(), end: z.string() })).default([]) })) });
app.get('/availability', needPasscode, async (req, res) => {
	const q = AvailabilityQuery.safeParse(req.query);
	if (!q.success) return void res.status(400).json({ error: q.error.issues[0]?.message ?? 'Bad range' });
	if (!calendarEnabled) return void res.json({ enabled: false });
	try {
		const out = await freeBusy(q.data.from, q.data.to);
		const parsed = out.ok ? BusyReply.safeParse(JSON.parse(out.text)) : undefined;
		if (!parsed?.success) return void res.status(502).json({ error: 'Calendar did not answer' });
		const busy = Object.values(parsed.data.calendars).flatMap((c) => c.busy);
		res.json({ enabled: true, calendar: AVAILABILITY_CALENDAR_ID, timeZone: TIME_ZONE, busy });
	} catch (e) {
		log('server', 'availability.failed', errInfo(e));
		res.status(502).json({ error: 'Calendar not reachable' });
	}
});

app.post('/sessions', needPasscode, async (req, res) => {
	const body = StartBody.safeParse(req.body);
	if (!body.success) return res.status(400).json({ error: z.prettifyError(body.error) });
	if (sessions.size >= MAX_SESSIONS) return res.status(503).json({ error: 'MetaMate is busy with other demos. Try again in a few minutes.' });

	let graph: GraphContext | undefined;
	if (body.data.graphId) {
		// The agent browser must sit behind the discovery network policy before it opens a prepared product.
		if (!process.env.AGENT_EGRESS_PROXY_URL) return res.status(503).json({ error: 'Graph demos need AGENT_EGRESS_PROXY_URL (the discovery egress proxy).' });
		try {
			graph = await graphContext(body.data.graphId);
		} catch (err) {
			const e = err as DiscoveryApiError;
			log('server', 'session.graph_failed', { graphId: body.data.graphId, code: e.code, status: e.status });
			if (e.code === 'DOMAIN_NOT_AUTHORISED') return res.status(403).json({ error: "This product's site is no longer authorised for a demo. Prepare it again." });
			return res.status(e.status === 404 ? 404 : 502).json({ error: e.status === 404 ? 'The prepared product has expired. Prepare it again.' : 'The product knowledge service is unavailable.' });
		}
	}

	let session: DemoSession;
	try {
		session = await DemoSession.start(body.data.url, body.data.productMap, graph);
	} catch (err) {
		await revokeEgress('server', graph);
		throw err;
	}
	sessions.set(session.id, session);
	const token = randomBytes(24).toString('base64url');
	sessionTokens.set(session.id, token);
	// The web app names rooms demo-<its session id>, and its join page is /join/<that id> (team colleagues).
	if (body.data.room?.startsWith('demo-')) session.joinLink = `${PUBLIC_WEB_URL}/join/${body.data.room.slice('demo-'.length)}`;
	log(session.id, 'call.join_link', { room: body.data.room, joinLink: session.joinLink ?? null });
	if (body.data.room) {
		try {
			const room = body.data.room;
			session.call = await joinCall(session.id, room, () => session.cdpPort, (text, from) => void chatTurn(session, text, from), (event, who) => onParticipant(session, event, who));
			sessionRooms.set(session.id, room);
			// An escalation in a call can be joined by an expert (escalations.ts).
			// The team's invite opens the call's join page with this escalation's key, so the expert may publish
			// camera and microphone (/api/token checks the key with GET /escalations/:id).
			session.onEscalated = (e) => {
				const { escalation, key } = createEscalation({ sessionId: session.id, room, ...e, evidence: session.evidence() });
				const auth = new URLSearchParams({ expert: escalation.escalationId, key });
				const inviteLink = session.joinLink ? `${session.joinLink}#${auth}` : `${PUBLIC_WEB_URL}/expert/${escalation.escalationId}#key=${key}`;
				return { escalationId: escalation.escalationId, inviteLink };
			};
			log(session.id, 'call.joined', { room });
		} catch (err) {
			log(session.id, 'call.join_failed', { room: body.data.room, ...errInfo(err) });
			await endSession(session.id, 'call_join_failed');
			return res.status(502).json({ error: (err as Error).message });
		}
	}
	// A page that never opens its voice socket (closed early, crashed) would keep this Chrome forever.
	setTimeout(() => {
		if (voiceSockets.has(session.id) || sessions.get(session.id) !== session) return;
		log(session.id, 'session.never_connected', { waitedMs: UNOPENED_MS });
		void endSession(session.id, 'never_connected');
	}, UNOPENED_MS).unref();
	res.status(201).json({ sessionId: session.id, token, model: process.env.LLM_MODEL, mode: graph ? 'graph' : 'free', ...(graph ? { product: graph.productName } : {}) });
});

/**
 * LiveKit's own report of someone joining or leaving the session's room. Only an identity minted for one of
 * this session's escalations (/api/token checks the key) counts as an expert; nothing else marks a join.
 */
function onParticipant(session: DemoSession, event: 'joined' | 'left', who: { identity: string; name: string }) {
	const escalationId = escalationOfIdentity(who.identity);
	if (!escalationId) return;
	const escalation = getEscalation(escalationId);
	if (!escalation || escalation.sessionId !== session.id) return log(session.id, 'human.unknown_expert', { escalationId });
	if (event === 'joined') {
		escalation.status = 'joined';
		escalation.expertName = who.name;
		escalation.joinedAt = Date.now();
		logInvite({ session: session.id, escalationId, department: escalation.department, status: 'joined', expert: who.name, waitedMs: escalation.joinedAt - escalation.createdAt });
		void session.humanJoined({ name: who.name, escalationId, department: escalation.department });
	} else if (session.human?.escalationId === escalationId) {
		if (escalation.status === 'joined') escalation.status = 'left';
		logInvite({ session: session.id, escalationId, department: escalation.department, status: 'left', expert: who.name, ...(escalation.joinedAt ? { ms: Date.now() - escalation.joinedAt } : {}) });
		session.humanLeft('left');
	}
}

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
			// A request only: nobody has joined until LiveKit reports it (onParticipant).
			if (e.type === 'escalate') void say(`Requesting a ${e.department} colleague: ${e.reason}${e.joinLink ? `\nJoin the call: ${e.joinLink}` : ''}`);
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
	if (!session || !ownsSession(req.params.id, req.get('x-session-token'))) return res.status(404).json({ error: 'No such session' });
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

// ── Expert handoff ──
// The room a session is in, for the web app's token route (prospect audio once an expert joins).
app.get('/sessions/:id/room', (req, res) => {
	const room = sessionRooms.get(req.params.id);
	if (!room || !ownsSession(req.params.id, req.get('x-session-token'))) return res.status(404).json({ error: 'No such session' });
	res.json({ room, expertPresent: !!sessions.get(req.params.id)?.human });
});

// Operators (service secret) list open escalations with their join links, to pass on by hand.
app.get('/escalations', (_req, res) => void res.json({ escalations: openEscalations(WEB_URL) }));

// The expert's briefing; only for the holder of the escalation key (from the join link).
app.get('/escalations/:id', (req, res) => {
	const escalation = findEscalation(req.params.id, req.get('x-expert-key'));
	if (!escalation || !sessions.has(escalation.sessionId)) return res.status(404).json({ error: 'No such escalation, or the demo has ended' });
	res.json(escalation);
});

// The expert hands the call back to MetaMate (they may stay in the room).
app.post('/escalations/:id/handback', (req, res) => {
	const escalation = findEscalation(req.params.id, req.get('x-expert-key'));
	const session = escalation && sessions.get(escalation.sessionId);
	if (!escalation || !session) return res.status(404).json({ error: 'No such escalation, or the demo has ended' });
	escalation.status = 'handed_back';
	logInvite({ session: session.id, escalationId: escalation.escalationId, department: escalation.department, status: 'handed_back', expert: escalation.expertName, ...(escalation.joinedAt ? { ms: Date.now() - escalation.joinedAt } : {}) });
	if (session.human?.escalationId === escalation.escalationId) session.humanLeft('handed_back');
	res.json({ ok: true });
});

app.delete('/sessions/:id', async (req, res) => {
	if (!sessions.has(req.params.id) || !ownsSession(req.params.id, req.get('x-session-token'))) return res.status(404).json({ error: 'No such session' });
	await endSession(req.params.id, 'deleted');
	res.status(204).end();
});

app.use((err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
	log(logId(req), 'http.error', { method: req.method, path: req.path, ...errInfo(err) }, { stack: err.stack });
	res.status(500).json({ error: err.message });
});

// AGENT_PORT (shared apps/.env), else PORT; 4100 by default.
const port = Number(process.env.AGENT_PORT ?? process.env.PORT ?? 4100);
// Express 5 hands listen errors (e.g. port in use) to this callback instead of throwing.
const server = app.listen(port, (err) => {
	if (err) throw err;
	console.log(`MetaMate agent on http://localhost:${port} (model: ${process.env.LLM_MODEL})`);
});

// Voice: one WebSocket per session at /sessions/:id/voice?token=<session token> (see voice.ts for the protocol).
const wss = new WebSocketServer({ noServer: true, maxPayload: 1_000_000 });
// A page that closes or reloads without "End call" would leave its Chrome, screencast and LiveKit publisher
// running, slowing every other call. Sessions whose page had a voice socket end this long after the last one
// closes (unless one reconnects); endSession also revokes the session's egress credential.
const ORPHAN_MS = num(process.env.AGENT_SESSION_ORPHAN_MS, 60_000);
const voiceSockets = new Map<string, number>();
const orphanTimers = new Map<string, NodeJS.Timeout>();
const UNOPENED_MS = num(process.env.AGENT_SESSION_UNOPENED_MS, 30_000);
server.on('upgrade', (req, socket, head) => {
	const url = new URL(req.url ?? '', 'http://x');
	const id = /^\/sessions\/([^/]+)\/voice$/.exec(url.pathname)?.[1];
	const session = id && sessions.get(id);
	if (!session || !ownsSession(id, url.searchParams.get('token'))) {
		socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
		return;
	}
	wss.handleUpgrade(req, socket, head, (ws) => {
		// Skip frames while the console is behind (slow link), so the view stays live instead of lagging.
		// In a LiveKit call the page shows the video track and only needs these frames until it plays: 1 fps is enough.
		const stop = watchScreen(
			() => session.cdpPort,
			(data) => ws.readyState === ws.OPEN && ws.bufferedAmount < 1_000_000 && ws.send(JSON.stringify({ type: 'frame', data })),
			session.call ? 1000 : 0,
		);
		voiceSockets.set(id, (voiceSockets.get(id) ?? 0) + 1);
		clearTimeout(orphanTimers.get(id));
		ws.on('close', () => {
			stop();
			const left = (voiceSockets.get(id) ?? 1) - 1;
			voiceSockets.set(id, left);
			// A closed tab may never send DELETE: free its browser soon rather than at the idle limit.
			if (left === 0) orphanTimers.set(id, setTimeout(() => sessions.has(id) && (voiceSockets.get(id) ?? 0) === 0 && void endSession(id, 'voice_closed'), ORPHAN_MS).unref());
		});
		attachVoice(ws, session);
	});
});

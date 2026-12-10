import express from 'express';
import { z } from 'zod';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DemoSession } from './agent.ts';
import { errInfo, log } from './log.ts';

// shortcut: sessions live in memory on this machine (one headed browser each); move to a worker registry if we scale past one box.
const sessions = new Map<string, DemoSession>();

// Log under the session's file only for known ids; a raw URL segment must never become a file path.
const logId = (req: express.Request) => {
	const id = /^\/sessions\/([^/]+)/.exec(req.path)?.[1];
	return id && sessions.has(id) ? id : 'server';
};

const StartBody = z.object({ url: z.url({ protocol: /^https?$/ }), productMap: z.unknown().optional() });
const MessageBody = z.object({ text: z.string().trim().min(1).max(2000) });

const app = express();
app.use(express.json({ limit: '1mb' }));
// Agent console for watching and chatting with the agent: open http://localhost:PORT/
app.use(express.static(join(dirname(fileURLToPath(import.meta.url)), '..', 'public')));
app.use((req, res, next) => {
	const t = Date.now();
	res.on('finish', () => log(logId(req), res.statusCode >= 400 ? 'http.failed' : 'http', { method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - t }));
	next();
});

app.post('/sessions', async (req, res) => {
	const body = StartBody.safeParse(req.body);
	if (!body.success) return res.status(400).json({ error: z.prettifyError(body.error) });
	const session = await DemoSession.start(body.data.url, body.data.productMap);
	sessions.set(session.id, session);
	res.status(201).json({ sessionId: session.id, model: process.env.LLM_MODEL });
});

app.post('/sessions/:id/messages', async (req, res) => {
	const session = sessions.get(req.params.id);
	if (!session) return res.status(404).json({ error: 'No such session' });
	const body = MessageBody.safeParse(req.body);
	if (!body.success) return res.status(400).json({ error: z.prettifyError(body.error) });
	// shortcut: no barge-in; a question that arrives mid-action is rejected, not queued.
	if (session.busy) return res.status(409).json({ error: 'Agent is still acting on the previous message' });
	session.busy = true;
	try {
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
	} finally {
		session.busy = false;
	}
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

const port = Number(process.env.PORT ?? 4000);
// Express 5 hands listen errors (e.g. port in use) to this callback instead of throwing.
app.listen(port, (err) => {
	if (err) throw err;
	console.log(`MetaMate agent on http://localhost:${port} (model: ${process.env.LLM_MODEL})`);
});

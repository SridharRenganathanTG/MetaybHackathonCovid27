// Voice end-to-end without a microphone: synthesize the prospect's speech with Deepgram TTS, stream it to
// /sessions/:id/voice like the browser mic would, and check transcript, actions, agent audio and barge-in.
// Usage: npm start (in another terminal), then npm run voice-smoke
import assert from 'node:assert/strict';
import WebSocket from 'ws';

const BASE = `http://localhost:${process.env.AGENT_PORT ?? process.env.PORT ?? 4100}`;
const KEY = process.env.DEEPGRAM_API_KEY!;

async function speech(text: string) {
	const r = await fetch('https://api.deepgram.com/v1/speak?model=aura-2-orion-en&encoding=linear16&sample_rate=16000&container=none', {
		method: 'POST', headers: { Authorization: `Token ${KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ text }),
	});
	assert.ok(r.ok, `TTS for test speech failed: ${r.status}`);
	return Buffer.concat([Buffer.from(await r.arrayBuffer()), Buffer.alloc(16000 * 2 * 1.5)]); // + 1.5s silence for end-of-turn
}

/** Streams PCM in real time, 80ms frames, like the browser mic. */
async function talk(ws: WebSocket, pcm: Buffer) {
	for (let i = 0; i < pcm.length; i += 2560) {
		ws.send(pcm.subarray(i, i + 2560));
		await new Promise((r) => setTimeout(r, 80));
	}
}

// The agent API needs the service secret; the session's own token opens its voice socket and ends it.
const SERVICE: Record<string, string> = process.env.AGENT_SERVICE_SECRET ? { 'x-agent-secret': process.env.AGENT_SERVICE_SECRET } : {};
const { sessionId, token } = await (await fetch(`${BASE}/sessions`, { method: 'POST', headers: { 'content-type': 'application/json', ...SERVICE }, body: JSON.stringify({ url: process.env.VOICE_SMOKE_URL ?? `${process.env.WEB_URL ?? 'http://localhost:3000'}/stockpilot/dashboard` }) })).json() as { sessionId: string; token: string };
console.log('session', sessionId);
const ws = new WebSocket(`${BASE.replace('http', 'ws')}/sessions/${sessionId}/voice?token=${encodeURIComponent(token)}`);
await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });

const events: any[] = [];
let audioBytes = 0;
let firstAudioAt = 0;
let userAt = 0;
ws.on('message', (data, isBinary) => {
	if (isBinary) {
		audioBytes += (data as Buffer).length;
		if (!firstAudioAt) firstAudioAt = Date.now();
		return;
	}
	const e = JSON.parse(data.toString());
	if (e.type !== 'transcript') console.log(`  <- ${e.type}${e.text ? `: ${e.text}` : ''}${e.name ? ` ${e.name}` : ''}${e.response ? ` stopped=${e.response.stopped ?? '-'} "${e.response.message.slice(0, 80)}"` : ''}`);
	if (e.type === 'user') { userAt = Date.now(); firstAudioAt = 0; }
	events.push(e);
});
const waitFor = (pred: (e: any) => boolean, ms: number) => new Promise<any>((resolve, reject) => {
	const t0 = Date.now();
	const tick = setInterval(() => {
		const hit = events.find(pred);
		if (hit) { clearInterval(tick); resolve(hit); } else if (Date.now() - t0 > ms) { clearInterval(tick); reject(new Error('timed out waiting')); }
	}, 50);
});

try {
	// 1. A spoken request is transcribed, acted on, and answered out loud.
	// The default target is the local StockPilot demo (the agent browser may only reach authorised apps).
	console.log('-> speaking: open the products page');
	await talk(ws, await speech('Can you show me the products page?'));
	const user = await waitFor((e) => e.type === 'user', 10_000);
	assert.match(user.text, /products/i, 'transcript');
	const done = await waitFor((e) => e.type === 'done', 90_000);
	assert.ok(done.response.actions.some((a: any) => /^browser_(navigate|click)$/.test(a.type) && a.ok), 'expected the agent to open the page');
	assert.ok(audioBytes > 24000 * 2, `expected agent speech audio, got ${audioBytes} bytes`);
	console.log(`   first agent audio ${firstAudioAt - userAt}ms after end of turn; ${(audioBytes / 48000).toFixed(1)}s of speech`);

	// 2. Barge-in: interrupt a longer turn mid-way by talking over it.
	events.length = 0;
	console.log('-> speaking: long request, then interrupting');
	await talk(ws, await speech('Walk me through the dashboard, then the purchase orders, then the sales reports, and explain each one.'));
	await waitFor((e) => e.type === 'say', 30_000);
	await talk(ws, await speech('Wait, stop. What is this app for?'));
	await waitFor((e) => e.type === 'stop_audio', 10_000);
	const second = await waitFor((e) => e.type === 'user' && /what is this app/i.test(e.text), 15_000);
	assert.ok(second);
	const doneAfter = await waitFor((e) => e.type === 'done' && e.response.stopped !== 'interrupted', 90_000);
	assert.ok(doneAfter.response.message, 'expected an answer after barge-in');
	console.log('VOICE SMOKE PASS');
} finally {
	ws.close();
	await fetch(`${BASE}/sessions/${sessionId}`, { method: 'DELETE', headers: { ...SERVICE, 'x-session-token': token } });
}

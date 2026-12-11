// Voice for a session: browser mic -> Deepgram Flux (speech-to-text with end-of-turn detection) -> agent,
// and everything the agent says -> Deepgram Aura-2 (text-to-speech) -> browser speakers. Barge-in included.
//
// Browser <-> server protocol on /sessions/:id/voice
//   browser -> server  binary: 16 kHz mono linear16 PCM (mic, ~80ms frames)
//                      text:   {"type":"text","text":"..."}   a typed message, answered with voice
//                              {"type":"interrupt"}             stop talking / acting
//   server -> browser  binary: 24 kHz mono linear16 PCM (agent speech), in order
//                      text:   {"type":"transcript","text"}    live, while the prospect talks
//                              {"type":"user","text"}          the prospect's finished turn
//                              {"type":"stop_audio"}           drop anything queued for playback
//                              {"type":"frame","data"}          live view of the agent's browser, base64 JPEG
//                              AgentEvent | {"type":"done",...} | {"type":"error",...}  (as the HTTP stream)
import WebSocket from 'ws';
import type { DemoSession, AgentEvent } from './agent.ts';
import { errInfo, log } from './log.ts';
import { addressedRequest } from './guards.ts';

export const KEY = process.env.DEEPGRAM_API_KEY;
const VOICE = process.env.TTS_VOICE ?? 'aura-2-thalia-en';
export const FLUX_URL = 'wss://api.deepgram.com/v2/listen?model=flux-general-en&encoding=linear16&sample_rate=16000&eot_threshold=0.7&eot_timeout_ms=3000&keyterm=MetaMate'; // keyterm: hear the name right
const TTS_URL = `https://api.deepgram.com/v1/speak?model=${VOICE}&encoding=linear16&sample_rate=24000&container=none`;
const TTS_BYTES_PER_SEC = 24000 * 2;
// Barge in only once the prospect has said a couple of words, so a cough or a "mm-hm" doesn't cut the agent off.
const BARGE_IN_WORDS = 3;
// Room noise and side chatter arrive as short fragments ("I think", "Saudi"). Ignore one-word turns unless
// they are a real short answer.
const SHORT_OK = /^(yes|yeah|yep|no|nope|ok|okay|sure|stop|wait|go|next|thanks|thank you|go ahead|continue|pricing|sales)\b/i;
const TTS_RETRIES = 1;
// Pacing (see DemoSession.pace): the next action may start this long before the current sentence ends,
// because the cursor takes about that long to glide to its target.
const PACE_LEAD_MS = 400;
// Speech-in safety nets. Flux only ends a turn on silence it hears, so if the mic stops mid-sentence (muted,
// moved into the call, device lost) the turn would hang: close the stream after this gap; the next audio opens a
// fresh one. Flux sends an update about every 0.3s, so silence from it this long while audio flows means it stalled.
const MIC_GAP_MS = 1500;
const FLUX_STALL_MS = 5000;
// In a call with other people, MetaMate only answers when addressed ("MetaMate, show them billing").
// A name said on its own ("MetaMate.") is often its own turn, with the request in the next one.
const NAME_ONLY_MS = 6000;

export function attachVoice(client: WebSocket, session: DemoSession) {
	const id = session.id;
	// Without a key the socket still carries typed turns and the screen, just no speech.
	if (!KEY) client.send(JSON.stringify({ type: 'error', error: 'DEEPGRAM_API_KEY is not set; voice is off, typing still works.' }));
	log(id, 'voice.connected');

	const send = (msg: object) => client.readyState === WebSocket.OPEN && client.send(JSON.stringify(msg));

	// ── Speech out: a queue of sentences, synthesized and streamed one after another ──
	const queue: string[] = [];
	let speaking = false;
	let ttsAbort: AbortController | undefined;
	let audioEndsAt = 0; // estimated wall-clock time the browser finishes playing what we sent
	let turnStartedAt = 0; // when the prospect's last turn ended (for first-audio latency)
	let firstAudioPending = false;

	const speak = (raw: string) => {
		const text = raw.replace(/[*_`#]+/g, ''); // models write markdown; don't let TTS read the symbols out
		if (!KEY || !text.trim()) return;
		queue.push(text);
		if (!speaking) void drain();
	};

	const drain = async () => {
		speaking = true;
		while (queue.length) {
			const text = queue.shift()!;
			ttsAbort = new AbortController();
			const t = Date.now();
			let sent = false;
			for (let attempt = 0; ; attempt++) try {
				const r = await fetch(TTS_URL, {
					method: 'POST',
					headers: { Authorization: `Token ${KEY}`, 'content-type': 'application/json' },
					body: JSON.stringify({ text }),
					signal: ttsAbort.signal,
				});
				if (!r.ok || !r.body) throw new Error(`TTS HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
				let carry: Buffer | undefined; // PCM samples are 2 bytes; never split one across frames
				for await (const chunk of r.body) {
					let buf = Buffer.from(chunk);
					if (carry) buf = Buffer.concat([carry, buf]);
					const even = buf.length - (buf.length % 2);
					carry = even < buf.length ? buf.subarray(even) : undefined;
					if (!even || client.readyState !== WebSocket.OPEN) continue;
					session.call?.speak(buf.subarray(0, even)); // the same speech for a colleague in the call
					client.send(buf.subarray(0, even));
					sent = true;
					audioEndsAt = Math.max(audioEndsAt, Date.now()) + (even / TTS_BYTES_PER_SEC) * 1000;
					if (firstAudioPending) {
						firstAudioPending = false;
						log(id, 'voice.first_audio', { msSinceTurnEnd: Date.now() - turnStartedAt, text });
					}
				}
				log(id, 'voice.tts', { ms: Date.now() - t, chars: text.length, attempt });
				break;
			} catch (e) {
				// Barged in: this sentence is dropped, but keep draining, since the next turn may already have queued speech.
				if (ttsAbort.signal.aborted) break;
				// A network blip ("fetch failed") before any audio went out: try once more.
				if (!sent && attempt < TTS_RETRIES) {
					log(id, 'voice.tts_retry', { text, ...errInfo(e) });
					await new Promise((r) => setTimeout(r, 300));
					continue;
				}
				log(id, 'voice.tts_failed', { text, ...errInfo(e) });
				break;
			}
		}
		speaking = false;
	};

	const stopSpeaking = () => {
		queue.length = 0;
		ttsAbort?.abort();
		session.call?.stopSpeaking();
		audioEndsAt = 0;
		send({ type: 'stop_audio' });
	};

	// Graph-mode demonstrations (executor.ts) wait until their narration has been heard before moving the screen on.
	const speechIdle = async (signal: AbortSignal, maxMs: number) => {
		const until = Date.now() + maxMs;
		while (!signal.aborted && Date.now() < until && client.readyState === WebSocket.OPEN && (speaking || queue.length || Date.now() < audioEndsAt)) {
			await new Promise((r) => setTimeout(r, 100));
		}
	};
	session.speechIdle = speechIdle;

	// Model-driven actions wait for the narration before them, so the cursor and the voice stay in step.
	const pace = async (signal: AbortSignal) => {
		while (!signal.aborted && (queue.length || speaking || Date.now() < audioEndsAt - PACE_LEAD_MS)) {
			await new Promise((r) => setTimeout(r, 50));
		}
	};
	session.pace = pace;

	// Phase 7 (expert handoff): events outside a turn. An expert joining stops MetaMate's speech at once.
	const notify: NonNullable<DemoSession['notify']> = (e) => {
		if (e.type === 'stop_audio') return stopSpeaking();
		send(e);
		if (e.type === 'say') speak(e.text);
	};
	session.notify = notify;

	// ── One agent turn, from a finished spoken or typed message; no text = the agent opens the call ──
	const runTurn = async (text?: string, opts: { addressed?: boolean } = {}) => {
		turnStartedAt = Date.now();
		firstAudioPending = true;
		const emit = (e: AgentEvent) => {
			send(e);
			if (e.type === 'say') speak(e.text);
		};
		try {
			const response = text === undefined ? await session.open(emit) : await session.ask(text, emit, opts);
			if (!response) return; // already opened (a reconnecting client)
			// An interrupted turn stays quiet: the next turn owns the floor. Its 'done' still closes its chat bubble.
			if (response.stopped !== 'interrupted' && response.message && response.message !== response.narration.at(-1)) speak(response.message);
			send({ type: 'done', response, usage: response.usage, ms: Date.now() - turnStartedAt });
		} catch (e) {
			log(id, 'voice.turn_failed', errInfo(e), { stack: (e as Error).stack });
			send({ type: 'error', error: (e as Error).message });
		}
	};

	const bargeIn = (why: string) => {
		const agentActive = session.busy || speaking || Date.now() < audioEndsAt;
		if (!agentActive) return;
		log(id, 'voice.bargein', { why, busy: session.busy, speaking });
		stopSpeaking();
		void session.interrupt('barge-in');
	};

	// A finished spoken turn goes straight to the agent: Flux has already decided the prospect stopped talking.
	const hear = (transcript: string) => {
		const text = transcript.trim();
		if (text.split(/\s+/).length < 2 && !SHORT_OK.test(text)) return log(id, 'voice.ignored', { transcript, why: 'too short' });
		// startedMsAgo: when they began saying it, so the transcript shows it in speaking order
		send({ type: 'user', text, startedMsAgo: turnSince ? Date.now() - turnSince : 0 });
		void runTurn(text);
	};

	// ── Speech in: Deepgram Flux, opened on the first mic frame, reopened if it drops ──
	let flux: WebSocket | undefined;
	let pending: Buffer[] = [];
	let bargedThisTurn = false;
	let fluxHeardAt = 0; // last message from Flux
	let micGap: NodeJS.Timeout | undefined;
	const endFlux = (why: string) => {
		const ws = flux;
		if (!ws) return;
		flux = undefined; // the next mic frame opens a fresh stream
		log(id, 'voice.stt_reset', { why });
		if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'CloseStream' })); // flushes the last turn
		setTimeout(() => ws.terminate(), 3000);
	};
	let turnSince = 0;

	const openFlux = () => {
		const ws = new WebSocket(FLUX_URL, { headers: { Authorization: `Token ${KEY}` } });
		flux = ws;
		ws.on('open', () => {
			fluxHeardAt = Date.now();
			log(id, 'voice.stt_open');
			for (const b of pending) ws.send(b);
			pending = [];
		});
		ws.on('message', (raw) => {
			fluxHeardAt = Date.now();
			let m: any;
			try {
				m = JSON.parse(raw.toString());
			} catch {
				return;
			}
			if (m.type === 'Error') return log(id, 'voice.stt_failed', { code: m.code, description: m.description });
			if (m.type === 'Warning') return log(id, 'voice.stt_warning', { code: m.code, description: m.description });
			if (m.type !== 'TurnInfo') return;
			const transcript: string = m.transcript ?? '';
			if (m.event === 'StartOfTurn') {
				bargedThisTurn = false;
				turnSince = Date.now();
			}
			if ((m.event === 'Update' || m.event === 'StartOfTurn') && transcript) {
				send({ type: 'transcript', text: transcript });
				if (!bargedThisTurn && transcript.trim().split(/\s+/).length >= BARGE_IN_WORDS) {
					bargedThisTurn = true;
					bargeIn('prospect started talking');
				}
			}
			if (m.event === 'EndOfTurn') {
				bargedThisTurn = false;
				if (!transcript.trim()) return;
				log(id, 'voice.eot', { transcript, confidence: m.end_of_turn_confidence, trigger: m.trigger });
				hear(transcript);
			}
		});
		ws.on('unexpected-response', (_req, res) => {
			let body = '';
			res.on('data', (d) => (body += d));
			res.on('end', () => log(id, 'voice.stt_failed', { status: res.statusCode, body: body.slice(0, 300) }));
		});
		ws.on('error', (e) => log(id, 'voice.stt_failed', errInfo(e)));
		ws.on('close', (code) => {
			log(id, 'voice.stt_closed', { code });
			if (flux === ws) flux = undefined; // reopened lazily on the next mic frame
		});
	};

	client.on('message', (data, isBinary) => {
		if (isBinary) {
			if (!KEY) return;
			const buf = data as Buffer;
			clearTimeout(micGap);
			micGap = setTimeout(() => endFlux('mic stopped'), MIC_GAP_MS);
			if (flux?.readyState === WebSocket.OPEN && Date.now() - fluxHeardAt > FLUX_STALL_MS) endFlux('speech-to-text stalled');
			if (!flux) openFlux();
			if (flux!.readyState === WebSocket.OPEN) flux!.send(buf);
			else if (pending.length < 50) pending.push(buf); // ~4s buffered while connecting
			return;
		}
		let msg: { type?: string; text?: string };
		try {
			msg = JSON.parse(data.toString());
		} catch {
			return;
		}
		if (msg.type === 'interrupt') return bargeIn('interrupt button');
		if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
			stopSpeaking();
			void runTurn(msg.text.trim().slice(0, 2000));
		}
	});

	// People in the LiveKit call (a colleague, and the prospect once their mic moves into the call): they get the
	// floor over MetaMate, and MetaMate takes a turn only when one of them addresses it by name.
	if (session.call) {
		const lastSaid = new Map<string, { text: string; at: number }>(); // per person in the call
		session.call.onHeard = (h) => {
			if (!h.final) {
				// People in the call get the floor: MetaMate goes quiet but keeps doing what it was asked (on screen).
				const talking = speaking || Date.now() < audioEndsAt;
				if (talking && h.text.split(/\s+/).length >= BARGE_IN_WORDS) {
					log(id, 'voice.yield', { name: h.name });
					stopSpeaking();
				}
				return;
			}
			const prev = lastSaid.get(h.identity);
			const text = prev && Date.now() - prev.at < NAME_ONLY_MS ? `${prev.text} ${h.text}` : h.text;
			lastSaid.set(h.identity, { text: h.text, at: Date.now() });
			if (addressedRequest(text) === undefined) return; // not for MetaMate, or just its name so far
			lastSaid.delete(h.identity); // one request per mention
			log(id, 'voice.addressed', { name: h.name, text });
			void runTurn(`(${h.name}, in the call) ${text}`, { addressed: true });
		};
	}

	// The agent speaks first: greeting, what the product does, first tour stop.
	void runTurn();

	client.on('close', () => {
		log(id, 'voice.disconnected');
		if (session.speechIdle === speechIdle) session.speechIdle = undefined;
		if (session.notify === notify) session.notify = undefined;
		clearTimeout(micGap);
		if (session.call) session.call.onHeard = undefined;
		if (session.pace === pace) session.pace = undefined;
		stopSpeaking();
		if (flux?.readyState === WebSocket.OPEN) flux.send(JSON.stringify({ type: 'CloseStream' }));
		flux?.close();
	});
}

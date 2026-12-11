// Puts the agent into a LiveKit call: its browser goes out as a screen share, and the call chat
// (topic 'lk.chat', what @livekit/components-react uses) becomes the way to tell it what to do.
import {
	AudioFrame, AudioSource, LocalAudioTrack, LocalVideoTrack, Room, RoomEvent, TrackPublishOptions, TrackSource,
	VideoBufferType, VideoFrame, VideoSource,
	type RemoteParticipant,
} from '@livekit/rtc-node';
import { Worker } from 'node:worker_threads';
import { z } from 'zod';
import { watchScreen } from './screencast.ts';
import { VIEWPORT } from './viewport.ts';
import { errInfo, log } from './log.ts';
import { PASSCODE_HEADER } from './guards.ts';
import { transcribeRoom, type Heard } from './room-stt.ts';

const CHAT_TOPIC = 'lk.chat';
const WIDTH = VIEWPORT.width;
const HEIGHT = VIEWPORT.height;
// Screencast only sends frames when the page changes; resend the last one so late joiners see something.
const KEEPALIVE_MS = 1000;
// At most 5 fps into the call: each frame is a 4.5 MB RGBA decode plus a synchronous RGBA->I420 conversion
// on the main thread. Uncapped, a moving page outran GC and multi-second pauses froze voice after ~3 minutes.
const MIN_FRAME_MS = 200;
const STATS_MS = 10_000;
const VOICE_RATE = 24_000; // what voice.ts gets from Deepgram TTS
const VOICE_FRAME = VOICE_RATE / 10; // 100ms
const WEB_URL = process.env.WEB_URL ?? 'http://localhost:3000';
const TokenResponse = z.object({ token: z.string().min(1), serverUrl: z.url() });

export type OnChat = (text: string, from: string) => void;
/**
 * Phase 7 extension (expert handoff): someone joined or left the room, as reported by LiveKit itself.
 * Identities are minted by /api/token, so the caller can tell an expert from a prospect by identity.
 */
export type OnParticipant = (event: 'joined' | 'left', who: { identity: string; name: string }) => void;

/**
 * Streams the agent's browser into a LiveKit video source. JPEG decoding (~50ms a frame in pure JS) runs
 * in a worker and only the newest frame is decoded: decoding on the main thread stalled Deepgram, TTS and
 * the model calls whenever the page moved. Returns stop().
 */
export function publishScreen(id: string, cdpPort: () => number | undefined, source: VideoSource) {
	let last: VideoFrame | undefined;
	// A screencast frame can still arrive after close(); captureFrame on a closed source throws, and an
	// uncaught throw here would crash the whole agent process (every session), so drop late frames.
	let closed = false;
	let pushedAt = 0;
	const push = (frame: VideoFrame) => {
		if (closed) return;
		last = frame;
		try {
			pushedAt = Date.now();
			source.captureFrame(frame, BigInt(pushedAt * 1000));
		} catch {
			closed = true;
		}
	};
	// Only while the page is still: frames that are already flowing need no resend.
	const keepalive = setInterval(() => last && Date.now() - pushedAt >= KEEPALIVE_MS && push(last), KEEPALIVE_MS / 2);

	// Diagnostics, logged every 10s: frames published and dropped, main-thread time spent publishing.
	const stats = { published: 0, dropped: 0, mainMs: 0 };
	const statsTimer = setInterval(() => {
		if (stats.published || stats.dropped) log(id, 'call.frames', { ...stats, mainMs: Math.round(stats.mainMs) });
		stats.published = stats.dropped = stats.mainMs = 0;
	}, STATS_MS);

	const decoder = new Worker(new URL('./jpeg-worker.js', import.meta.url));
	let busy = false;
	let waiting: string | undefined; // newest frame that arrived while the worker was busy
	const decode = (jpegBase64: string) => {
		if (busy) {
			if (waiting) stats.dropped++;
			waiting = jpegBase64;
			return;
		}
		busy = true;
		decoder.postMessage(jpegBase64);
	};
	decoder.on('message', (msg: { data?: Uint8Array; width: number; height: number }) => {
		// Not only frames: under `node --watch`, Node itself posts {'watch:import': …} from workers.
		if (!(msg?.data instanceof Uint8Array)) return;
		const { data, width, height } = msg;
		const t = performance.now();
		push(new VideoFrame(data, width, height, VideoBufferType.RGBA));
		stats.mainMs += performance.now() - t;
		stats.published++;
		busy = false;
		if (waiting) {
			const next = waiting;
			waiting = undefined;
			decode(next);
		}
	});
	decoder.on('error', (err) => log(id, 'call.decoder_failed', errInfo(err)));

	const stopScreen = watchScreen(cdpPort, decode, MIN_FRAME_MS);
	return () => {
		closed = true;
		clearInterval(keepalive);
		clearInterval(statsTimer);
		stopScreen();
		void decoder.terminate();
	};
}

export async function joinCall(id: string, roomName: string, cdpPort: () => number | undefined, onChat: OnChat, onParticipant?: OnParticipant) {
	// Same token endpoint the web app uses, so the agent needs no LiveKit secrets of its own. It proves it is
	// the agent with the service secret, and passes the shared passcode gate of a public deployment.
	const headers: Record<string, string> = {};
	if (process.env.AGENT_SERVICE_SECRET) headers['x-agent-secret'] = process.env.AGENT_SERVICE_SECRET;
	if (process.env.DEMO_PASSCODE) headers[PASSCODE_HEADER] = process.env.DEMO_PASSCODE;
	const res = await fetch(`${WEB_URL}/api/token?${new URLSearchParams({ room: roomName, name: 'MetaMate' })}`, { headers });
	const body = TokenResponse.safeParse(await res.json().catch(() => null));
	if (!res.ok || !body.success) throw new Error(`Could not get a LiveKit token from ${WEB_URL} (HTTP ${res.status})`);

	const room = new Room();
	await room.connect(body.data.serverUrl, body.data.token, { autoSubscribe: false, dynacast: true });
	log(id, 'call.connected', { room: roomName, serverUrl: body.data.serverUrl });

	const source = new VideoSource(WIDTH, HEIGHT);
	const track = LocalVideoTrack.createVideoTrack('metamate-browser', source);
	await room.localParticipant!.publishTrack(track, new TrackPublishOptions({ source: TrackSource.SOURCE_SCREENSHARE }));
	const stopScreen = publishScreen(id, cdpPort, source);

	// MetaMate's voice, for everyone else in the room (a colleague who joins). The prospect's page skips this
	// track: it already plays the same speech from the voice socket.
	const voice = new AudioSource(VOICE_RATE, 1);
	await room.localParticipant!.publishTrack(
		LocalAudioTrack.createAudioTrack('metamate-voice', voice),
		new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }),
	);
	let voiceQueue = Promise.resolve();
	let voiceGen = 0; // bumped on barge-in, so chunks already queued are dropped

	room.registerTextStreamHandler(CHAT_TOPIC, async (reader, { identity }) => {
		const text = (await reader.readAll()).trim();
		if (text) onChat(text, identity);
	});

	// Phase 7 extension (expert handoff): forward the room's own join and leave events. Anyone already in
	// the room when the agent connected is reported as joined too.
	if (onParticipant) {
		const who = (p: RemoteParticipant) => ({ identity: p.identity, name: p.name || p.identity });
		room.on(RoomEvent.ParticipantConnected, (p) => onParticipant('joined', who(p)));
		room.on(RoomEvent.ParticipantDisconnected, (p) => onParticipant('left', who(p)));
		for (const p of room.remoteParticipants.values()) onParticipant('joined', who(p));
	}

	const call = {
		/** Set by the voice layer: what people in the call are saying (see room-stt.ts). */
		onHeard: undefined as ((h: Heard) => void) | undefined,
		say: (text: string) => room.localParticipant!.sendText(text, { topic: CHAT_TOPIC }).then(() => {}),
		/** 24 kHz mono 16-bit PCM, even length (whole samples). Paced into the room at real time. */
		speak(pcm: Buffer) {
			const gen = voiceGen;
			const samples = new Int16Array(new Uint8Array(pcm).buffer); // copy: Int16Array needs an aligned buffer
			voiceQueue = voiceQueue.then(async () => {
				// captureFrame waits while its 1s queue is full; feed at most 100ms per frame so one chunk always fits.
				for (let i = 0; i < samples.length && gen === voiceGen; i += VOICE_FRAME) {
					const part = samples.subarray(i, i + VOICE_FRAME);
					await voice.captureFrame(new AudioFrame(part, VOICE_RATE, 1, part.length));
				}
			}).catch((e) => log(id, 'call.voice_failed', errInfo(e)));
		},
		stopSpeaking() {
			voiceGen++;
			voice.clearQueue();
		},
		async close() {
			stopScreen();
			stopStt();
			voiceGen++;
			await Promise.all([source.close(), voice.close()]).catch(() => {});
			await room.disconnect();
		},
	};
	const stopStt = transcribeRoom(id, room, (h) => call.onHeard?.(h));
	return call;
}

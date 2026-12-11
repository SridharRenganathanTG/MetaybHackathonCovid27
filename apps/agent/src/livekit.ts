// Puts the agent into a LiveKit call: its browser goes out as a screen share, and the call chat
// (topic 'lk.chat', what @livekit/components-react uses) becomes the way to tell it what to do.
import {
	LocalVideoTrack, Room, TrackPublishOptions, TrackSource,
	VideoBufferType, VideoFrame, VideoSource,
} from '@livekit/rtc-node';
import { Worker } from 'node:worker_threads';
import { z } from 'zod';
import { watchScreen } from './screencast.ts';
import { VIEWPORT } from './viewport.ts';
import { errInfo, log } from './log.ts';

const CHAT_TOPIC = 'lk.chat';
const WIDTH = VIEWPORT.width;
const HEIGHT = VIEWPORT.height;
// Screencast only sends frames when the page changes; resend the last one so late joiners see something.
const KEEPALIVE_MS = 1000;
const STATS_MS = 10_000;
const WEB_URL = process.env.WEB_URL ?? 'http://localhost:3000';
const TokenResponse = z.object({ token: z.string().min(1), serverUrl: z.url() });

export type OnChat = (text: string, from: string) => void;

/**
 * Streams the agent's browser into a LiveKit video source. JPEG decoding (~50ms a frame in pure JS) runs
 * in a worker and only the newest frame is decoded: decoding on the main thread stalled Deepgram, TTS and
 * the model calls whenever the page moved. Returns stop().
 */
export function publishScreen(id: string, cdpPort: () => number | undefined, source: VideoSource) {
	let last: VideoFrame | undefined;
	const push = (frame: VideoFrame) => {
		last = frame;
		source.captureFrame(frame, BigInt(Date.now() * 1000));
	};
	const keepalive = setInterval(() => last && push(last), KEEPALIVE_MS);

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

	const stopScreen = watchScreen(cdpPort, decode);
	return () => {
		clearInterval(keepalive);
		clearInterval(statsTimer);
		stopScreen();
		void decoder.terminate();
	};
}

export async function joinCall(id: string, roomName: string, cdpPort: () => number | undefined, onChat: OnChat) {
	// Same token endpoint the web app uses, so the agent needs no LiveKit secrets of its own.
	const res = await fetch(`${WEB_URL}/api/token?${new URLSearchParams({ room: roomName, name: 'MetaMate' })}`);
	const body = TokenResponse.safeParse(await res.json().catch(() => null));
	if (!res.ok || !body.success) throw new Error(`Could not get a LiveKit token from ${WEB_URL} (HTTP ${res.status})`);

	const room = new Room();
	await room.connect(body.data.serverUrl, body.data.token, { autoSubscribe: false, dynacast: true });
	log(id, 'call.connected', { room: roomName, serverUrl: body.data.serverUrl });

	const source = new VideoSource(WIDTH, HEIGHT);
	const track = LocalVideoTrack.createVideoTrack('metamate-browser', source);
	await room.localParticipant!.publishTrack(track, new TrackPublishOptions({ source: TrackSource.SOURCE_SCREENSHARE }));
	const stopScreen = publishScreen(id, cdpPort, source);

	room.registerTextStreamHandler(CHAT_TOPIC, async (reader, { identity }) => {
		const text = (await reader.readAll()).trim();
		if (text) onChat(text, identity);
	});

	return {
		say: (text: string) => room.localParticipant!.sendText(text, { topic: CHAT_TOPIC }).then(() => {}),
		async close() {
			stopScreen();
			await source.close().catch(() => {});
			await room.disconnect();
		},
	};
}

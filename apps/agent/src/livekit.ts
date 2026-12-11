// Puts the agent into a LiveKit call: its browser goes out as a screen share, and the call chat
// (topic 'lk.chat', what @livekit/components-react uses) becomes the way to tell it what to do.
import {
	LocalVideoTrack, Room, RoomEvent, TrackPublishOptions, TrackSource,
	VideoBufferType, VideoFrame, VideoSource,
	type RemoteParticipant,
} from '@livekit/rtc-node';
import jpeg from 'jpeg-js';
import { z } from 'zod';
import { watchScreen } from './screencast.ts';

const CHAT_TOPIC = 'lk.chat';
const WIDTH = 1280;
const HEIGHT = 800;
// Screencast only sends frames when the page changes; resend the last one so late joiners see something.
const KEEPALIVE_MS = 1000;
const WEB_URL = process.env.WEB_URL ?? 'http://localhost:3000';
const TokenResponse = z.object({ token: z.string().min(1), serverUrl: z.url() });

export type OnChat = (text: string, from: string) => void;
/**
 * Phase 7 extension (expert handoff): someone joined or left the room, as reported by LiveKit itself.
 * Identities are minted by /api/token, so the caller can tell an expert from a prospect by identity.
 */
export type OnParticipant = (event: 'joined' | 'left', who: { identity: string; name: string }) => void;

export async function joinCall(roomName: string, cdpPort: () => number | undefined, onChat: OnChat, onParticipant?: OnParticipant) {
	// Same token endpoint the web app uses, so the agent needs no LiveKit secrets of its own.
	const res = await fetch(`${WEB_URL}/api/token?${new URLSearchParams({ room: roomName, name: 'MetaMate' })}`, {
		headers: process.env.AGENT_SERVICE_SECRET ? { 'x-agent-secret': process.env.AGENT_SERVICE_SECRET } : {},
	});
	const body = TokenResponse.safeParse(await res.json().catch(() => null));
	if (!res.ok || !body.success) throw new Error(`Could not get a LiveKit token from ${WEB_URL} (HTTP ${res.status})`);

	const room = new Room();
	await room.connect(body.data.serverUrl, body.data.token, { autoSubscribe: false, dynacast: true });

	const source = new VideoSource(WIDTH, HEIGHT);
	const track = LocalVideoTrack.createVideoTrack('metamate-browser', source);
	await room.localParticipant!.publishTrack(track, new TrackPublishOptions({ source: TrackSource.SOURCE_SCREENSHARE }));

	let last: VideoFrame | undefined;
	// A screencast frame can still arrive after close(); captureFrame on a closed source throws, and an
	// uncaught throw here would crash the whole agent process (every session), so drop late frames.
	let closed = false;
	const push = (frame: VideoFrame) => {
		if (closed) return;
		last = frame;
		try {
			source.captureFrame(frame, BigInt(Date.now() * 1000));
		} catch {
			closed = true;
		}
	};
	const keepalive = setInterval(() => last && push(last), KEEPALIVE_MS);
	const stopScreen = watchScreen(cdpPort, (data) => {
		const img = jpeg.decode(Buffer.from(data, 'base64'), { useTArray: true, formatAsRGBA: true });
		push(new VideoFrame(img.data, img.width, img.height, VideoBufferType.RGBA));
	});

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

	return {
		say: (text: string) => room.localParticipant!.sendText(text, { topic: CHAT_TOPIC }).then(() => {}),
		async close() {
			closed = true;
			clearInterval(keepalive);
			stopScreen();
			await source.close().catch(() => {});
			await room.disconnect();
		},
	};
}

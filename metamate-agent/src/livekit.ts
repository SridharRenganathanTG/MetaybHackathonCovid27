// Puts the agent into a LiveKit call: its browser goes out as a screen share, and the call chat
// (topic 'lk.chat', what @livekit/components-react uses) becomes the way to tell it what to do.
import {
	LocalVideoTrack, Room, RoomEvent, TrackPublishOptions, TrackSource,
	VideoBufferType, VideoFrame, VideoSource,
} from '@livekit/rtc-node';
import jpeg from 'jpeg-js';
import type { BrowserContext, CDPSession, Page } from 'playwright-core';
import { z } from 'zod';
import { VIEWPORT } from './browser.ts';

const CHAT_TOPIC = 'lk.chat';
// Screencast only sends frames when the page changes; resend the last one so late joiners see something.
const KEEPALIVE_MS = 1000;
const WEB_URL = process.env.WEB_URL ?? 'http://localhost:3000';
const TokenResponse = z.object({ token: z.string().min(1), serverUrl: z.url() });

export type OnChat = (text: string, from: string) => void;

export async function joinCall(roomName: string, context: BrowserContext, onChat: OnChat) {
	// Same token endpoint the web app uses, so the agent needs no LiveKit secrets of its own.
	const res = await fetch(`${WEB_URL}/api/token?${new URLSearchParams({ room: roomName, name: 'MetaMate' })}`);
	const body = TokenResponse.safeParse(await res.json().catch(() => null));
	if (!res.ok || !body.success) throw new Error(`Could not get a LiveKit token from ${WEB_URL} (HTTP ${res.status})`);

	const room = new Room();
	await room.connect(body.data.serverUrl, body.data.token, { autoSubscribe: false, dynacast: true });

	const source = new VideoSource(VIEWPORT.width, VIEWPORT.height);
	const track = LocalVideoTrack.createVideoTrack('metamate-browser', source);
	await room.localParticipant!.publishTrack(track, new TrackPublishOptions({ source: TrackSource.SOURCE_SCREENSHARE }));

	let last: VideoFrame | undefined;
	const push = (frame: VideoFrame) => {
		last = frame;
		source.captureFrame(frame, BigInt(Date.now() * 1000));
	};
	const keepalive = setInterval(() => last && push(last), KEEPALIVE_MS);

	// Follow whichever page is newest (the agent has no tab tools, so normally there is just one).
	let cdp: CDPSession | undefined;
	const capture = async (page: Page) => {
		await cdp?.detach().catch(() => {});
		cdp = await context.newCDPSession(page);
		const session = cdp;
		session.on('Page.screencastFrame', ({ data, sessionId }) => {
			session.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
			const img = jpeg.decode(Buffer.from(data, 'base64'), { useTArray: true, formatAsRGBA: true });
			push(new VideoFrame(img.data, img.width, img.height, VideoBufferType.RGBA));
		});
		await session.send('Page.startScreencast', { format: 'jpeg', quality: 80, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height });
	};
	const onPage = (page: Page) => void capture(page).catch(() => {});
	context.on('page', onPage);
	const current = context.pages().at(-1);
	if (current) await capture(current);

	room.registerTextStreamHandler(CHAT_TOPIC, async (reader, { identity }) => {
		const text = (await reader.readAll()).trim();
		if (text) onChat(text, identity);
	});

	return {
		say: (text: string) => room.localParticipant!.sendText(text, { topic: CHAT_TOPIC }).then(() => {}),
		async close() {
			clearInterval(keepalive);
			context.off('page', onPage);
			await cdp?.detach().catch(() => {});
			await source.close().catch(() => {});
			await room.disconnect();
		},
	};
}

// Transcribes the people in the LiveKit call: a colleague who joined, and the prospect once their mic moves
// into the call. One Deepgram Flux stream per audio track; each finished turn is posted to the room on
// TRANSCRIPT_TOPIC, with how long ago it started, so pages can place it in speaking order.
import { AudioStream, RoomEvent, TrackKind, type RemoteParticipant, type RemoteTrack, type RemoteTrackPublication, type Room } from '@livekit/rtc-node';
import WebSocket from 'ws';
import { FLUX_URL, KEY } from './voice.ts';
import { errInfo, log } from './log.ts';

export const TRANSCRIPT_TOPIC = 'metamate.transcript';
const RATE = 16_000; // what FLUX_URL is set up for
const BATCH = 8; // LiveKit gives 10ms frames; Deepgram prefers ~80ms chunks

/** What a person in the call is saying: live (final false) while they talk, then the finished turn. */
export type Heard = { identity: string; name: string; text: string; final: boolean };

export function transcribeRoom(id: string, room: Room, onHeard: (h: Heard) => void) {
	const stops = new Map<string, () => void>(); // track sid -> stop
	const want = (pub: RemoteTrackPublication) => {
		if (pub.kind === TrackKind.KIND_AUDIO) pub.setSubscribed(true);
	};
	for (const p of room.remoteParticipants.values()) for (const pub of p.trackPublications.values()) want(pub);
	room.on(RoomEvent.TrackPublished, want);
	room.on(RoomEvent.TrackSubscribed, (track, pub, p) => {
		if (track.kind === TrackKind.KIND_AUDIO && KEY && !stops.has(pub.sid!)) stops.set(pub.sid!, listen(id, room, track, p, onHeard));
	});
	room.on(RoomEvent.TrackUnsubscribed, (_track, pub) => {
		stops.get(pub.sid!)?.();
		stops.delete(pub.sid!);
	});
	return () => {
		for (const stop of stops.values()) stop();
		stops.clear();
	};
}

function listen(id: string, room: Room, track: RemoteTrack, p: RemoteParticipant, onHeard: (h: Heard) => void) {
	const who = { identity: p.identity, name: p.name || p.identity };
	log(id, 'call.stt_start', who);
	let ws: WebSocket | undefined;
	let turnStartedAt = 0;
	let stopped = false;

	// Opened on the first audio and again after Deepgram closes an idle stream (a muted mic sends nothing).
	const open = () => {
		const s = new WebSocket(FLUX_URL, { headers: { Authorization: `Token ${KEY}` } });
		s.on('message', (raw) => {
			let m: any;
			try {
				m = JSON.parse(raw.toString());
			} catch {
				return;
			}
			if (m.type !== 'TurnInfo') return;
			if (m.event === 'StartOfTurn') turnStartedAt = Date.now();
			const text = (m.transcript ?? '').trim();
			if (!text) return;
			if (m.event === 'Update' || m.event === 'StartOfTurn') return onHeard({ ...who, text, final: false });
			if (m.event !== 'EndOfTurn') return;
			onHeard({ ...who, text, final: true });
			const startedMsAgo = turnStartedAt ? Date.now() - turnStartedAt : 0;
			turnStartedAt = 0;
			log(id, 'call.stt_turn', { ...who, text });
			room.localParticipant
				?.sendText(JSON.stringify({ ...who, text, startedMsAgo }), { topic: TRANSCRIPT_TOPIC })
				.catch((e) => log(id, 'call.stt_post_failed', errInfo(e)));
		});
		s.on('error', (e) => log(id, 'call.stt_failed', { ...who, ...errInfo(e) }));
		s.on('close', () => {
			if (ws === s) ws = undefined;
		});
		return s;
	};

	const reader = new AudioStream(track, RATE, 1).getReader();
	void (async () => {
		let batch: Buffer[] = [];
		for (;;) {
			const { value: frame, done } = await reader.read();
			if (done || stopped) break;
			batch.push(Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength));
			if (batch.length < BATCH) continue;
			ws ??= open();
			if (ws.readyState === WebSocket.OPEN) ws.send(Buffer.concat(batch));
			batch = []; // audio from before the socket opened is dropped: a few hundred ms at most
		}
	})().catch((e) => log(id, 'call.stt_failed', { ...who, ...errInfo(e) }));

	return () => {
		stopped = true;
		void reader.cancel().catch(() => {});
		ws?.close();
		log(id, 'call.stt_stop', who);
	};
}

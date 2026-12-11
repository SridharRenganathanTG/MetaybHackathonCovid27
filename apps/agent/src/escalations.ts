// Escalations to a human expert, kept in memory beside the sessions they belong to.
//
// An escalation is created when a session that is in a LiveKit room calls escalate_to_human. It holds an
// evidence-backed briefing (what the prospect asked, what was verifiably shown, the screen they are on) and a
// random key. The join link, /expert/<id>#key=<key>, is the only way to read the briefing or get an expert
// LiveKit token. Operators who hold AGENT_SERVICE_SECRET list the links (GET /escalations, or
// `npm run escalations`) and pass them on by hand. Nothing here says an expert joined: only the LiveKit room's
// own ParticipantConnected event does (see livekit.ts and DemoSession.humanJoined).
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

/** LiveKit identity prefix of an expert. /api/token gives it only to a holder of a valid escalation key. */
export const EXPERT_IDENTITY = 'expert:';
const TTL_MS = 60 * 60_000;

export interface EscalationEvidence {
	product: string | null;
	/** Capabilities a workflow run verified on screen this session. */
	shown: string[];
	/** The screen a state check last verified, if any. */
	onScreen: string | null;
}

export interface Escalation {
	escalationId: string;
	sessionId: string;
	room: string;
	department: string;
	reason: string;
	/** The prospect's own words that led to the escalation. */
	question: string;
	/** The agent's summary for the expert. */
	briefing: string;
	evidence: EscalationEvidence;
	createdAt: number;
	expiresAt: number;
	status: 'requested' | 'joined' | 'left' | 'handed_back';
	expertName?: string;
	/** Where the team invite stands (invites.ts logs every step). */
	invite?: { status: 'sending' | 'sent' | 'failed' | 'skipped'; via?: 'calendar' | 'email'; recipients?: number; reason?: string; at: number };
	joinedAt?: number;
}

const store = new Map<string, { escalation: Escalation; key: string }>();

const sweep = () => {
	const now = Date.now();
	for (const [id, e] of store) if (e.escalation.expiresAt < now) store.delete(id);
};

export function createEscalation(input: Omit<Escalation, 'escalationId' | 'createdAt' | 'expiresAt' | 'status'>): { escalation: Escalation; key: string } {
	sweep();
	const now = Date.now();
	const escalation: Escalation = { ...input, escalationId: randomUUID(), createdAt: now, expiresAt: now + TTL_MS, status: 'requested' };
	const entry = { escalation, key: randomBytes(24).toString('base64url') };
	store.set(escalation.escalationId, entry);
	return entry;
}

/** The escalation, only for the holder of its key. */
export function findEscalation(id: string, key: string | undefined | null): Escalation | undefined {
	const entry = store.get(id);
	if (!entry || entry.escalation.expiresAt < Date.now() || !key) return undefined;
	const a = Buffer.from(key);
	const b = Buffer.from(entry.key);
	return a.length === b.length && timingSafeEqual(a, b) ? entry.escalation : undefined;
}

export function getEscalation(id: string): Escalation | undefined {
	const entry = store.get(id);
	return entry && entry.escalation.expiresAt >= Date.now() ? entry.escalation : undefined;
}

/** For operators (service secret): open escalations with their join links. */
export function openEscalations(webUrl: string) {
	sweep();
	return [...store.values()]
		.filter((e) => e.escalation.status !== 'handed_back')
		.map(({ escalation, key }) => ({ ...escalation, joinUrl: `${webUrl}/expert/${escalation.escalationId}#key=${key}` }));
}

export function dropEscalations(sessionId: string) {
	for (const [id, e] of store) if (e.escalation.sessionId === sessionId) store.delete(id);
}

/** "expert:<escalationId>:<random>" → escalationId, for identities minted by /api/token. */
export function escalationOfIdentity(identity: string): string | undefined {
	if (!identity.startsWith(EXPERT_IDENTITY)) return undefined;
	return identity.slice(EXPERT_IDENTITY.length).split(':')[0] || undefined;
}

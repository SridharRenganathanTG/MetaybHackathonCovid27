// The colleague-invite log: one JSON line per step of every invite (sending, sent or failed, the colleague
// joining or leaving), across all sessions, in logs/invites.jsonl. It answers "did the invite go out, to whom,
// how, and how long until someone came?" without digging through each session's log.
// The join link is logged with its key masked: the full link lets anyone speak in the call as the expert.
// Operators get full links from GET /escalations (service secret) or `npm run escalations`.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { log } from './log.ts';

const DIR = process.env.LOG_DIR ?? 'logs';
mkdirSync(DIR, { recursive: true });
export const INVITE_LOG = join(DIR, 'invites.jsonl');

export type InviteStatus = 'sending' | 'sent' | 'failed' | 'skipped' | 'joined' | 'left' | 'handed_back';

export interface InviteEntry {
	session: string;
	escalationId?: string;
	department: string;
	status: InviteStatus;
	/** How the invite went out: Google Calendar or an emailed invite.ics. */
	via?: 'calendar' | 'email';
	/** Team addresses invited (internal staff, from TEAM_INVITE_EMAILS). */
	to?: string[];
	link?: string;
	reason?: string;
	/** How long sending took. */
	ms?: number;
	/** From the request to the colleague joining. */
	waitedMs?: number;
	expert?: string;
}

/** The link with any key reduced to its first 4 characters ("key=AbCd…"). */
export const maskLink = (link: string) => link.replace(/\b(key=)([^&#\s]+)/g, (_, k: string, v: string) => `${k}${v.slice(0, 4)}…`);

export function logInvite(entry: InviteEntry) {
	const line = { t: new Date().toISOString(), ...entry, ...(entry.link ? { link: maskLink(entry.link) } : {}) };
	try {
		appendFileSync(INVITE_LOG, `${JSON.stringify(line)}\n`);
	} catch {
		// the session log below still has it
	}
	const { session, ...rest } = line;
	log(session, `invite.${entry.status}`, { ...rest, t: undefined });
}

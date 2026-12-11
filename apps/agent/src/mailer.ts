// Email fallback: when Google Calendar can't be used (not set up, or its call fails), invites go out as an
// email with an invite.ics attached. Sent through Brevo's HTTPS API when BREVO_API_KEY is set (hosts like Railway
// block outbound SMTP), else Gmail SMTP with an App Password. Off unless SMTP_USER plus a key or password are set.
import nodemailer from 'nodemailer';
import { randomUUID } from 'node:crypto';
import { errInfo, log } from './log.ts';

const USER = process.env.SMTP_USER;
const BREVO_KEY = process.env.BREVO_API_KEY;
export const mailEnabled = !!(USER && (BREVO_KEY || process.env.SMTP_PASS));

let transport: ReturnType<typeof nodemailer.createTransport> | undefined;

export interface Invite {
	to: string[];
	start: Date;
	end: Date;
	summary: string;
	description: string;
	location?: string;
}

/** iCalendar TEXT escaping (RFC 5545 §3.3.11). */
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
/** 20261214T093000Z */
const utc = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
/** Long lines continue on the next line after a space (RFC 5545 §3.1).
 *  shortcut: counts characters, not octets; non-ASCII text can make a line a little over 75 bytes, which clients accept. */
const fold = (line: string) => {
	const parts = [line.slice(0, 75)];
	for (let i = 75; i < line.length; i += 74) parts.push(` ${line.slice(i, i + 74)}`);
	return parts.join('\r\n');
};

/** A METHOD:REQUEST invite, so mail clients show Accept / Decline and add it to the calendar. */
export function buildIcs(m: Invite & { organizer: string; uid?: string }) {
	return [
		'BEGIN:VCALENDAR',
		'PRODID:-//MetaMate//Demo Agent//EN',
		'VERSION:2.0',
		'METHOD:REQUEST',
		'BEGIN:VEVENT',
		`UID:${m.uid ?? `${randomUUID()}@metamate`}`,
		`DTSTAMP:${utc(new Date())}`,
		`DTSTART:${utc(m.start)}`,
		`DTEND:${utc(m.end)}`,
		`SUMMARY:${esc(m.summary)}`,
		`DESCRIPTION:${esc(m.description)}`,
		...(m.location ? [`LOCATION:${esc(m.location)}`] : []),
		`ORGANIZER;CN=MetaMate:mailto:${m.organizer}`,
		...m.to.map((e) => `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${e}`),
		'STATUS:CONFIRMED',
		'END:VEVENT',
		'END:VCALENDAR',
	].map(fold).join('\r\n');
}

/** Brevo's transactional API over HTTPS. The sender (SMTP_USER) must be a verified sender in Brevo. */
async function sendBrevo(m: { to: string[]; subject: string; text: string; ics: string }) {
	const res = await fetch('https://api.brevo.com/v3/smtp/email', {
		method: 'POST',
		headers: { 'api-key': BREVO_KEY!, 'content-type': 'application/json', accept: 'application/json' },
		body: JSON.stringify({
			sender: { name: 'MetaMate', email: USER },
			to: m.to.map((email) => ({ email })),
			subject: m.subject,
			textContent: m.text,
			attachment: [{ name: 'invite.ics', content: Buffer.from(m.ics).toString('base64') }],
		}),
		signal: AbortSignal.timeout(15_000),
	});
	const body = (await res.json().catch(() => ({}))) as { messageId?: string; message?: string };
	if (!res.ok) throw Object.assign(new Error(`Brevo HTTP ${res.status}: ${body.message ?? 'no details'}`), { responseCode: res.status });
	return { messageId: body.messageId, accepted: m.to, rejected: [] as string[], response: `brevo ${res.status}` };
}

/** Emails the invite with invite.ics attached. */
export async function emailInvite(m: Invite) {
	if (!mailEnabled) throw new Error('SMTP_USER plus BREVO_API_KEY or SMTP_PASS are not set');
	const when = m.start.toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short', timeZone: process.env.CALENDAR_TIMEZONE || undefined });
	const t = Date.now();
	log('mail', 'mail.send', { via: BREVO_KEY ? 'brevo' : 'smtp', from: USER, to: m.to, subject: m.summary, start: m.start.toISOString(), location: m.location });
	try {
		const text = `${m.summary}\nWhen: ${when}\n${m.location ? `Where: ${m.location}\n` : ''}\n${m.description}\n\nThe attached invite.ics adds it to your calendar.`;
		const ics = buildIcs({ ...m, organizer: USER! });
		const info = BREVO_KEY
			? await sendBrevo({ to: m.to, subject: m.summary, text, ics })
			: await (transport ??= nodemailer.createTransport({ service: 'gmail', auth: { user: USER, pass: process.env.SMTP_PASS } })).sendMail({
				from: `MetaMate <${USER}>`,
				to: m.to,
				subject: m.summary,
				text,
				icalEvent: { filename: 'invite.ics', method: 'REQUEST', content: ics },
			});
		// Gmail can accept the message but reject some recipients: both lists matter when someone "never got it".
		log('mail', info.rejected.length ? 'mail.sent_partial_failed' : 'mail.sent', { to: m.to, ms: Date.now() - t, messageId: info.messageId, accepted: info.accepted, rejected: info.rejected, response: info.response });
		return { ok: true, text: `emailed to ${m.to.join(', ')} (${info.messageId})` };
	} catch (e: any) {
		// EAUTH = wrong or missing app password. ETIMEDOUT / ECONNECTION = the host blocks outbound SMTP:
		// Railway does on Free/Trial/Hobby plans (SMTP needs Pro): set BREVO_API_KEY there to send over HTTPS.
		log('mail', 'mail.send_failed', { to: m.to, ms: Date.now() - t, ...errInfo(e), command: e?.command, responseCode: e?.responseCode, response: e?.response });
		throw e;
	}
}

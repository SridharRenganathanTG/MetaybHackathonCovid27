// Email fallback: when Google Calendar can't be used (not set up, or its call fails), invites go out as an
// email with an invite.ics attached, sent through Gmail SMTP with an App Password. Off unless SMTP_USER/SMTP_PASS are set.
import nodemailer from 'nodemailer';
import { randomUUID } from 'node:crypto';

const USER = process.env.SMTP_USER;
export const mailEnabled = !!(USER && process.env.SMTP_PASS);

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

/** Emails the invite with invite.ics attached. */
export async function emailInvite(m: Invite) {
	if (!mailEnabled) throw new Error('SMTP_USER / SMTP_PASS are not set');
	transport ??= nodemailer.createTransport({ service: 'gmail', auth: { user: USER, pass: process.env.SMTP_PASS } });
	const when = m.start.toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short', timeZone: process.env.CALENDAR_TIMEZONE || undefined });
	const info = await transport.sendMail({
		from: `MetaMate <${USER}>`,
		to: m.to,
		subject: m.summary,
		text: `${m.summary}\nWhen: ${when}\n${m.location ? `Where: ${m.location}\n` : ''}\n${m.description}\n\nThe attached invite.ics adds it to your calendar.`,
		icalEvent: { filename: 'invite.ics', method: 'REQUEST', content: buildIcs({ ...m, organizer: USER! }) },
	});
	return { ok: true, text: `emailed to ${m.to.join(', ')} (${info.messageId})` };
}

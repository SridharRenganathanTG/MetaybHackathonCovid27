// Sends one test invite.ics to TEAM_INVITE_EMAILS, to check SMTP_USER / SMTP_PASS. Usage: npm run mail-test
import { TEAM_EMAILS } from '../src/calendar.ts';
import { emailInvite, mailEnabled } from '../src/mailer.ts';

if (!mailEnabled) {
	console.error('Set SMTP_USER and SMTP_PASS in apps/.env first.');
	process.exit(1);
}
if (!TEAM_EMAILS.length) {
	console.error('Set TEAM_INVITE_EMAILS in apps/.env first.');
	process.exit(1);
}
const start = new Date(Date.now() + 60 * 60_000);
const out = await emailInvite({
	to: TEAM_EMAILS,
	start,
	end: new Date(start.getTime() + 30 * 60_000),
	summary: 'MetaMate test invite',
	description: 'A test of the invite.ics email fallback. You can decline it.',
});
console.log(out.text);

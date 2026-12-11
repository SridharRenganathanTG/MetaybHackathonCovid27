// Calendar layer: one Google Calendar MCP server (@cocal/google-calendar-mcp) shared by every session, over stdio.
// It books follow-up calls on the calendar of the Google account authorised with `npm run calendar-auth`
// (usually a sales rep's or a shared sales calendar). Off unless GOOGLE_OAUTH_CREDENTIALS is set.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { errInfo, log } from './log.ts';

const CLI = join(dirname(createRequire(import.meta.url).resolve('@cocal/google-calendar-mcp/package.json')), 'build', 'index.js');

// Hosts like Railway only have env vars, no files. There GOOGLE_OAUTH_CREDENTIALS holds the OAuth client JSON itself
// and GOOGLE_CALENDAR_TOKENS the tokens.json from a local `npm run calendar-auth`; write them to files the MCP server reads.
const OAuthClient = z.object({ installed: z.object({ client_id: z.string(), client_secret: z.string() }) });
const jsonOf = (name: string, raw: string) => {
	try {
		return JSON.parse(raw) as unknown;
	} catch {
		throw new Error(`${name} looks like JSON but doesn't parse`);
	}
};
const inlineCreds = process.env.GOOGLE_OAUTH_CREDENTIALS?.trim();
const inlineTokens = process.env.GOOGLE_CALENDAR_TOKENS?.trim();
if (inlineCreds?.startsWith('{') || inlineTokens) {
	const dir = mkdtempSync(join(tmpdir(), 'gcal-'));
	if (inlineCreds?.startsWith('{')) {
		if (!OAuthClient.safeParse(jsonOf('GOOGLE_OAUTH_CREDENTIALS', inlineCreds)).success)
			throw new Error('GOOGLE_OAUTH_CREDENTIALS must be the OAuth client JSON of a Desktop app (an "installed" key)');
		process.env.GOOGLE_OAUTH_CREDENTIALS = join(dir, 'gcp-oauth.keys.json');
		writeFileSync(process.env.GOOGLE_OAUTH_CREDENTIALS, inlineCreds, { mode: 0o600 });
	}
	if (inlineTokens) {
		jsonOf('GOOGLE_CALENDAR_TOKENS', inlineTokens);
		// The MCP server writes refreshed tokens back here; a redeploy starts again from the variable, which is fine.
		process.env.GOOGLE_CALENDAR_MCP_TOKEN_PATH = join(dir, 'tokens.json');
		writeFileSync(process.env.GOOGLE_CALENDAR_MCP_TOKEN_PATH, inlineTokens, { mode: 0o600 });
	}
}
// The agent only reads free/busy and creates events: no listing, editing or deleting someone's calendar.
const ENABLED = 'get-freebusy,create-event';

export const calendarEnabled = !!process.env.GOOGLE_OAUTH_CREDENTIALS;
export const CALENDAR_ID = process.env.CALENDAR_ID || 'primary';
export const TIME_ZONE = process.env.CALENDAR_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone;
/** Whose calendar check_availability reads. Another account's email works once that calendar is shared with the authorised one. */
export const AVAILABILITY_CALENDAR_ID = process.env.AVAILABILITY_CALENDAR_ID || CALENDAR_ID;
/** Colleagues invited when the agent brings a person into the call, and to booked follow-ups. */
export const TEAM_EMAILS = z.array(z.email()).parse((process.env.TEAM_INVITE_EMAILS ?? '').split(',').map((e) => e.trim()).filter(Boolean));
/** Where people on other devices open the web app; join links point here. */
export const PUBLIC_WEB_URL = (process.env.PUBLIC_WEB_URL || process.env.WEB_URL || 'http://localhost:3000').replace(/\/$/, '');

let client: Promise<Client> | undefined;

/** What booking and team invites can use right now. No secrets: safe for logs and /health. */
export const bookingConfig = () => ({
	calendar: calendarEnabled,
	email: !!(process.env.SMTP_USER && process.env.SMTP_PASS),
	smtpUser: process.env.SMTP_USER || undefined,
	teamInvites: TEAM_EMAILS.length,
	calendarId: CALENDAR_ID,
	availabilityCalendarId: AVAILABILITY_CALENDAR_ID,
	timeZone: TIME_ZONE,
	publicWebUrl: PUBLIC_WEB_URL,
});

/** Connects on first use; a crashed server is restarted on the next call. */
function connect() {
	client ??= (async () => {
		const t = Date.now();
		log('calendar', 'calendar.connect', { tools: ENABLED, tokenPath: process.env.GOOGLE_CALENDAR_MCP_TOKEN_PATH || 'default' });
		const c = new Client({ name: 'metamate', version: '0.1.0' });
		// The SDK passes only a safe subset of env vars to the child; hand over the calendar ones explicitly.
		const env: Record<string, string> = { ...getDefaultEnvironment() };
		for (const k of ['GOOGLE_OAUTH_CREDENTIALS', 'GOOGLE_CALENDAR_MCP_TOKEN_PATH']) if (process.env[k]) env[k] = process.env[k]!;
		await c.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, 'start', '--enable-tools', ENABLED], env, stderr: 'inherit' }));
		c.onclose = () => {
			log('calendar', 'calendar.closed');
			client = undefined;
		};
		log('calendar', 'calendar.connected', { ms: Date.now() - t });
		return c;
	})().catch((e) => {
		log('calendar', 'calendar.connect_failed', errInfo(e));
		client = undefined;
		throw e;
	});
	return client;
}

async function call(name: string, args: Record<string, unknown>) {
	const t = Date.now();
	log('calendar', 'calendar.call', { tool: name, args });
	try {
		const res = await (await connect()).callTool({ name, arguments: args });
		const text = (res.content as { type: string; text?: string }[]).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
		log('calendar', res.isError ? 'calendar.call_failed' : 'calendar.call_ok', { tool: name, ms: Date.now() - t, result: text.slice(0, 1000) }, { fullResult: text });
		return { ok: !res.isError, text };
	} catch (e) {
		log('calendar', 'calendar.call_failed', { tool: name, ms: Date.now() - t, ...errInfo(e) });
		throw e;
	}
}

/** Busy slots on the availability calendar between two ISO times. */
export const freeBusy = (from: string, to: string) =>
	call('get-freebusy', { calendars: [{ id: AVAILABILITY_CALENDAR_ID }], timeMin: from, timeMax: to, timeZone: TIME_ZONE });

const team = (except = '') => TEAM_EMAILS.filter((e) => e.toLowerCase() !== except.toLowerCase()).map((email) => ({ email }));

/** Invites the team (TEAM_INVITE_EMAILS) to an event, e.g. "join the live call now" with the join link as location. */
export async function inviteTeam(m: { summary: string; description: string; location: string; start: Date; end: Date }) {
	return call('create-event', {
		calendarId: CALENDAR_ID,
		summary: m.summary,
		description: m.description,
		location: m.location,
		start: m.start.toISOString(),
		end: m.end.toISOString(),
		timeZone: TIME_ZONE,
		attendees: team(),
		sendUpdates: 'all',
	});
}

/** Creates the event with a Google Meet link and emails the invite to the prospect and the team. */
export async function bookMeeting(m: { email: string; name?: string; start: string; end: string; summary: string; description: string }) {
	const out = await call('create-event', {
		calendarId: CALENDAR_ID,
		summary: m.summary,
		description: m.description,
		start: m.start,
		end: m.end,
		timeZone: TIME_ZONE,
		attendees: [{ email: m.email, ...(m.name ? { displayName: m.name } : {}) }, ...team(m.email)],
		sendUpdates: 'all',
		conferenceData: { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } },
	});
	const meetLink = /https:\/\/meet\.google\.com\/[\w-]+/.exec(out.text)?.[0];
	return { ...out, meetLink };
}

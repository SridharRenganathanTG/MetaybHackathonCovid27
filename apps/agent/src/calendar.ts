// Calendar layer: one Google Calendar MCP server (@cocal/google-calendar-mcp) shared by every session, over stdio.
// It books follow-up calls on the calendar of the Google account authorised with `npm run calendar-auth`
// (usually a sales rep's or a shared sales calendar). Off unless GOOGLE_OAUTH_CREDENTIALS is set.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';

const CLI = join(dirname(createRequire(import.meta.url).resolve('@cocal/google-calendar-mcp/package.json')), 'build', 'index.js');
// The agent only reads free/busy and creates events: no listing, editing or deleting someone's calendar.
const ENABLED = 'get-freebusy,create-event';

export const calendarEnabled = !!process.env.GOOGLE_OAUTH_CREDENTIALS;
export const CALENDAR_ID = process.env.CALENDAR_ID || 'primary';
export const TIME_ZONE = process.env.CALENDAR_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone;

let client: Promise<Client> | undefined;

/** Connects on first use; a crashed server is restarted on the next call. */
function connect() {
	client ??= (async () => {
		const c = new Client({ name: 'metamate', version: '0.1.0' });
		// The SDK passes only a safe subset of env vars to the child; hand over the calendar ones explicitly.
		const env: Record<string, string> = { ...getDefaultEnvironment() };
		for (const k of ['GOOGLE_OAUTH_CREDENTIALS', 'GOOGLE_CALENDAR_MCP_TOKEN_PATH']) if (process.env[k]) env[k] = process.env[k]!;
		await c.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, 'start', '--enable-tools', ENABLED], env, stderr: 'inherit' }));
		c.onclose = () => { client = undefined; };
		return c;
	})().catch((e) => { client = undefined; throw e; });
	return client;
}

async function call(name: string, args: Record<string, unknown>) {
	const res = await (await connect()).callTool({ name, arguments: args });
	const text = (res.content as { type: string; text?: string }[]).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
	return { ok: !res.isError, text };
}

/** Busy slots on the sales calendar between two ISO times. */
export const freeBusy = (from: string, to: string) =>
	call('get-freebusy', { calendars: [{ id: CALENDAR_ID }], timeMin: from, timeMax: to, timeZone: TIME_ZONE });

/** Creates the event with a Google Meet link and emails the invite to the prospect. */
export async function bookMeeting(m: { email: string; name?: string; start: string; end: string; summary: string; description: string }) {
	const out = await call('create-event', {
		calendarId: CALENDAR_ID,
		summary: m.summary,
		description: m.description,
		start: m.start,
		end: m.end,
		timeZone: TIME_ZONE,
		attendees: [{ email: m.email, ...(m.name ? { displayName: m.name } : {}) }],
		sendUpdates: 'all',
		conferenceData: { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } },
	});
	const meetLink = /https:\/\/meet\.google\.com\/[\w-]+/.exec(out.text)?.[0];
	return { ...out, meetLink };
}

// Browser layer: we launch Chrome ourselves and a Playwright MCP server (over stdio) drives it via CDP.
// Owning the launch gives us a direct handle on the page, which the LiveKit screen share captures.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type OpenAI from 'openai';
import { chromium, type BrowserContext } from 'playwright-core';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

// Paints a visible agent cursor in every page; see cursor.js.
const CURSOR_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'cursor.js');
// cli.js isn't in the package's exports map, so locate it next to package.json.
const MCP_CLI = join(dirname(createRequire(import.meta.url).resolve('@playwright/mcp/package.json')), 'cli.js');
export const VIEWPORT = { width: 1280, height: 800 };

// The demo only needs to look around and click/type; no file, eval or tab tools.
const ALLOWED = new Set([
	'browser_navigate', 'browser_navigate_back', 'browser_snapshot', 'browser_click', 'browser_type',
	'browser_hover', 'browser_select_option', 'browser_press_key', 'browser_wait_for',
]);

export type Browser = Awaited<ReturnType<typeof openBrowser>>;

const freePort = () => new Promise<number>((resolve, reject) => {
	const srv = createServer().listen(0, '127.0.0.1', () => {
		const { port } = srv.address() as { port: number };
		srv.close(() => resolve(port));
	}).on('error', reject);
});

export async function openBrowser() {
	// A fresh profile dir per session, so several sessions don't fight over one profile.
	const profile = await mkdtemp(join(tmpdir(), 'metamate-profile-'));
	const port = await freePort();
	const context: BrowserContext = await chromium.launchPersistentContext(profile, {
		channel: 'chrome',
		headless: process.env.BROWSER_HEADLESS === 'true',
		viewport: VIEWPORT,
		args: [`--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1'],
	});
	await context.addInitScript({ path: CURSOR_SCRIPT });

	const client = new Client({ name: 'metamate', version: '0.1.0' });
	await client.connect(new StdioClientTransport({
		command: process.execPath,
		// --codegen none: drop the generated-code echo from results; fewer tokens for the model.
		args: [MCP_CLI, '--cdp-endpoint', `http://127.0.0.1:${port}`, '--codegen', 'none', '--output-dir', join(tmpdir(), 'metamate-mcp')],
		stderr: 'inherit',
	}));

	const tools: OpenAI.ChatCompletionTool[] = (await client.listTools()).tools
		.filter((t) => ALLOWED.has(t.name))
		.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));

	return {
		tools,
		context,
		has: (name: string) => ALLOWED.has(name),
		async call(name: string, args: Record<string, unknown>) {
			const res = await client.callTool({ name, arguments: args });
			const text = (res.content as { type: string; text?: string }[])
				.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
			return { ok: !res.isError, text };
		},
		async close() {
			await client.close().catch(() => {});
			await context.close().catch(() => {});
			await rm(profile, { recursive: true, force: true }).catch(() => {});
		},
	};
}

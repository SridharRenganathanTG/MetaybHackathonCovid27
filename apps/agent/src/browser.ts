// Browser layer: a Playwright MCP server per session, spoken to over stdio. Headless by default; the console
// shows the page through the DevTools screencast (see screencast.ts).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type OpenAI from 'openai';
import { createRequire } from 'node:module';
import { rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { VIEWPORT } from './viewport.ts';

// Paints a visible agent cursor in every page; see cursor.js.
const CURSOR_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'cursor.js');
// cli.js isn't in the package's exports map, so locate it next to package.json.
const MCP_CLI = join(dirname(createRequire(import.meta.url).resolve('@playwright/mcp/package.json')), 'cli.js');

// The demo only needs to look around and click/type; no file, eval or tab tools.
const ALLOWED = new Set([
	'browser_navigate', 'browser_navigate_back', 'browser_snapshot', 'browser_click', 'browser_type',
	'browser_hover', 'browser_select_option', 'browser_press_key', 'browser_wait_for',
]);

export type Browser = Awaited<ReturnType<typeof openBrowser>>;

/** A free local TCP port (closed again right away, so there is a tiny window for something else to take it). */
const freePort = () => new Promise<number>((resolve, reject) => {
	const srv = createServer().listen(0, '127.0.0.1', () => {
		const { port } = srv.address() as { port: number };
		srv.close(() => resolve(port));
	}).on('error', reject);
});

/** Session-scoped egress credential from the discovery API (Phase 8): lets the proxy allow the graph's own host. */
export interface EgressCredential {
	username: string;
	password: string;
}

export async function openBrowser(egress?: EgressCredential) {
	// A DevTools port on the browser MCP launches, so the console can stream its screen (local only).
	const cdpPort = await freePort();
	const config = join(tmpdir(), `metamate-mcp-${cdpPort}.json`);
	const proxyUrl = process.env.AGENT_EGRESS_PROXY_URL;
	// With a session credential, the proxy (still the same egress proxy) goes in the launch options, never on
	// the command line, so the secret does not appear in the process list. The file is owner-only and removed
	// once the browser has started. Chromium answers the proxy's 407 challenge with it.
	const proxy = proxyUrl && egress ? { server: proxyUrl, username: egress.username, password: egress.password } : undefined;
	const args = [
		`--remote-debugging-port=${cdpPort}`,
		// Containers have a tiny /dev/shm; Chrome then crashes on big pages unless it uses /tmp.
		'--disable-dev-shm-usage',
		// Chrome refuses to start as root (the usual container user) with its sandbox on.
		...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
	];
	// BROWSER_CHANNEL=chromium-headless-shell (the Docker image sets it): Chrome's automation build, under half the
	// memory of full headless Chrome (162 vs 349 MB measured on our demo app). Unset: this machine's Chrome.
	const channel = process.env.BROWSER_CHANNEL;
	const launchOptions = { ...(channel ? { channel } : {}), args, ...(proxy ? { proxy } : {}) };
	await writeFile(config, JSON.stringify({ browser: channel ? { browserName: 'chromium', launchOptions } : { launchOptions } }), { mode: 0o600 });

	const client = new Client({ name: 'metamate', version: '0.1.0' });
	await client.connect(new StdioClientTransport({
		command: process.execPath,
		// --isolated: in-memory profile, so several sessions don't fight over one profile dir.
		// --codegen none: drop the generated-code echo from results; fewer tokens for the model.
		// Graph sessions (with an egress credential): every request (loopback included: Playwright forces <-loopback>
		// through a proxy) goes through the discovery API's egress proxy, which applies its DNS-pinned IP policy, domain
		// and port allowlists to each request and redirect hop. --block-service-workers keeps workers from bypassing it.
		// Free sessions browse directly: the proxy refuses requests without a session credential, so they would time out.
		args: [MCP_CLI, '--isolated', '--codegen', 'none', '--output-dir', join(tmpdir(), 'metamate-mcp'), '--viewport-size', `${VIEWPORT.width},${VIEWPORT.height}`, '--init-script', CURSOR_SCRIPT, '--config', config,
			...(proxy ? ['--block-service-workers'] : []),
			...(process.env.BROWSER_HEADLESS === 'false' ? [] : ['--headless'])],
		stderr: 'inherit',
	}));

	// The MCP server has read its config by now; a credential must not linger on disk.
	if (proxy) await rm(config, { force: true });

	const tools: OpenAI.ChatCompletionTool[] = (await client.listTools()).tools
		.filter((t) => ALLOWED.has(t.name))
		.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));

	return {
		tools,
		cdpPort,
		has: (name: string) => ALLOWED.has(name),
		async call(name: string, args: Record<string, unknown>) {
			const res = await client.callTool({ name, arguments: args });
			const text = (res.content as { type: string; text?: string }[])
				.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
			return { ok: !res.isError, text };
		},
		close: () => client.close(),
	};
}

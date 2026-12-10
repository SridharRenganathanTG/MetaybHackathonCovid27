// Browser layer: a headed Playwright MCP server per session, spoken to over stdio.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type OpenAI from 'openai';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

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

export async function openBrowser() {
	const client = new Client({ name: 'metamate', version: '0.1.0' });
	await client.connect(new StdioClientTransport({
		command: process.execPath,
		// --isolated: in-memory profile, so several sessions don't fight over one profile dir.
		// --codegen none: drop the generated-code echo from results; fewer tokens for the model.
		args: [MCP_CLI, '--isolated', '--codegen', 'none', '--output-dir', join(tmpdir(), 'metamate-mcp'), '--viewport-size', '1280,800', '--init-script', CURSOR_SCRIPT, ...(process.env.BROWSER_HEADLESS === 'true' ? ['--headless'] : [])],
		stderr: 'inherit',
	}));

	const tools: OpenAI.ChatCompletionTool[] = (await client.listTools()).tools
		.filter((t) => ALLOWED.has(t.name))
		.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));

	return {
		tools,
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

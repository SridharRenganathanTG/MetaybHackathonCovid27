// Live view of the agent's browser: Chrome's own screencast (JPEG frames, sent only when the page changes)
// read over the DevTools port that browser.ts opens. Playwright MCP keeps driving the page; we only watch.
import WebSocket from 'ws';
import { VIEWPORT } from './viewport.ts';

type Target = { type: string; url: string; webSocketDebuggerUrl?: string };

/** Calls onFrame with base64 JPEGs until the returned stop() is called. Reconnects if the browser restarts. */
export function watchScreen(port: () => number | undefined, onFrame: (jpegBase64: string) => void) {
	let stopped = false;
	let ws: WebSocket | undefined;

	void (async () => {
		while (!stopped) {
			try {
				const targets = (await (await fetch(`http://127.0.0.1:${port()}/json/list`)).json()) as Target[];
				const pages = targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
				const page = pages.find((t) => t.url !== 'about:blank') ?? pages[0];
				if (page) {
					await new Promise<void>((done) => {
						ws = new WebSocket(page.webSocketDebuggerUrl!, { perMessageDeflate: false });
						ws.on('open', () => ws!.send(JSON.stringify({ id: 1, method: 'Page.startScreencast', params: { format: 'jpeg', quality: Number(process.env.SCREEN_JPEG_QUALITY ?? 85), maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height } })));
						ws.on('message', (raw) => {
							const m = JSON.parse(raw.toString());
							if (m.method !== 'Page.screencastFrame') return;
							onFrame(m.params.data);
							ws!.send(JSON.stringify({ id: 2, method: 'Page.screencastFrameAck', params: { sessionId: m.params.sessionId } }));
						});
						ws.on('close', () => done());
						ws.on('error', () => done());
					});
				}
			} catch { /* browser starting or restarting: try again shortly */ }
			if (!stopped) await new Promise((r) => setTimeout(r, 500));
		}
	})();

	return () => {
		stopped = true;
		ws?.close();
	};
}

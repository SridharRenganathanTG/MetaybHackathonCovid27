// Simulates the agent inside a LiveKit call, minus the LiveKit server: a real session and browser, the real
// screen-share frame pipeline into a LiveKit VideoSource, and agent turns that move the page. Measures how long
// the agent's one thread stalls, which is what Deepgram audio, TTS and model replies all wait behind.
// Usage: npm run call-sim -- [worker|inline] [url]
//   worker  the shipped pipeline (src/livekit.ts publishScreen: decode in a worker, newest frame only)
//   inline  the old pipeline: jpeg-js decode on the main thread for every frame
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { VideoBufferType, VideoFrame, VideoSource } from '@livekit/rtc-node';
import jpeg from 'jpeg-js';
import { DemoSession } from '../src/agent.ts';
import { publishScreen } from '../src/livekit.ts';
import { watchScreen } from '../src/screencast.ts';

const mode = process.argv[2] === 'inline' ? 'inline' : 'worker';
const url = process.argv[3] ?? 'https://demo.playwright.dev/todomvc';
const QUESTIONS = ['Add three tasks: Alpha, Beta and Gamma.', 'Mark Alpha as done, then show me only the active tasks.'];

const session = await DemoSession.start(url);
const source = new VideoSource(1280, 800);
let frames = 0;
const stop =
	mode === 'worker'
		? publishScreen(session.id, () => session.cdpPort, source)
		: watchScreen(() => session.cdpPort, (data) => {
				const img = jpeg.decode(Buffer.from(data, 'base64'), { useTArray: true, formatAsRGBA: true });
				source.captureFrame(new VideoFrame(img.data, img.width, img.height, VideoBufferType.RGBA), BigInt(Date.now() * 1000));
				frames++;
			});

const lag = monitorEventLoopDelay({ resolution: 10 });
lag.enable();
const turns: string[] = [];
for (const q of QUESTIONS) {
	const t = Date.now();
	const r = await session.ask(q, () => {});
	turns.push(`${((Date.now() - t) / 1000).toFixed(1)}s, ${r.actions.length} actions: "${r.message.slice(0, 60)}"`);
}
lag.disable();
stop();
await session.close();

const ms = (n: number) => `${Math.round(n / 1e6)}ms`;
console.log(`\nmode=${mode} url=${url} session=${session.id.slice(0, 8)}`);
for (const t of turns) console.log(`  turn: ${t}`);
console.log(`  event-loop stall: max ${ms(lag.max)}, p99 ${ms(lag.percentile(99))}, p90 ${ms(lag.percentile(90))}, mean ${ms(lag.mean)}`);
if (mode === 'inline') console.log(`  frames decoded on the main thread: ${frames}`);
else console.log(`  frame stats: see call.frames in logs/${session.id}.jsonl`);
process.exit(0);

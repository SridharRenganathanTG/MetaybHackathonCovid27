// Decodes screencast JPEGs off the main thread (about 50ms each in pure JS), so the agent's voice and
// model traffic never waits behind video. Input: base64 JPEG. Output: RGBA pixels (buffer transferred).
import { parentPort } from 'node:worker_threads';
import jpeg from 'jpeg-js';

parentPort.on('message', (b64) => {
	const img = jpeg.decode(Buffer.from(b64, 'base64'), { useTArray: true, formatAsRGBA: true });
	parentPort.postMessage({ data: img.data, width: img.width, height: img.height }, [img.data.buffer]);
});

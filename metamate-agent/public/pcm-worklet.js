// Mic capture: the AudioContext runs at 16 kHz, so this only converts to 16-bit PCM and batches
// 80ms frames (1280 samples), the chunk size Deepgram Flux recommends.
class PcmCapture extends AudioWorkletProcessor {
	constructor() {
		super();
		this.buf = new Int16Array(1280);
		this.n = 0;
	}

	process(inputs) {
		const ch = inputs[0]?.[0];
		if (!ch) return true;
		for (let i = 0; i < ch.length; i++) {
			const s = Math.max(-1, Math.min(1, ch[i]));
			this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
			if (this.n === this.buf.length) {
				this.port.postMessage(this.buf.buffer, [this.buf.buffer]);
				this.buf = new Int16Array(1280);
				this.n = 0;
			}
		}
		return true;
	}
}

registerProcessor('pcm-capture', PcmCapture);

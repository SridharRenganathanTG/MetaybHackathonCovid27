import { departments, type BrowserAction, type DemoAgent, type DemoEvent, type Department } from "./types";

/**
 * The real MetaMate (metamate-agent), over its voice WebSocket.
 * Protocol (see metamate-agent/src/voice.ts):
 *   page → agent   binary 16 kHz PCM mic frames · {"type":"text"} · {"type":"interrupt"}
 *   agent → page   binary 24 kHz PCM speech · frame · transcript · user · stop_audio · say · action · escalate · done · error
 * Sessions are created through our own /api/agent/sessions proxy, so the agent needs no CORS setup.
 */

/** Sent once the call opens, so MetaMate speaks first. It is not shown to the prospect. */
const INTRO =
  "Greet me in one short sentence as MetaMate, give a two-sentence overview of this product, then ask what I'd like to see first.";

type AgentWireEvent =
  | { type: "frame"; data: string }
  | { type: "transcript"; text: string }
  | { type: "user"; text: string }
  | { type: "stop_audio" }
  | { type: "say"; text: string; filler?: boolean }
  | { type: "action"; name: string; args: Record<string, unknown>; ok: boolean }
  | { type: "escalate"; department: string; reason: string; briefing: string }
  | {
      type: "done";
      response: { message?: string; narration?: string[]; stopped?: string };
    }
  | { type: "error"; error: string };

export type LiveAgentOptions = {
  /** The product to demo. Must be a URL the agent's browser can open. */
  url: string;
  /** Agent WebSocket base, e.g. ws://localhost:4100 */
  wsBase: string;
  /** Also put the agent into this LiveKit room (screen share + chat). */
  room?: string;
};

export class LiveDemoAgent implements DemoAgent {
  readonly kind = "live" as const;

  private emit: (e: DemoEvent) => void = () => {};
  private ws: WebSocket | null = null;
  private sessionId: string | null = null;
  private closed = false;
  private gen = 0; // React may connect twice in development; only the newest connection may proceed
  private lastQuestion = "";

  // Speech out
  private out: AudioContext | null = null;
  private gain: GainNode | null = null;
  private playAt = 0;
  private playing = new Set<AudioBufferSourceNode>();
  private audioOn = false;
  private audioTimer: ReturnType<typeof setTimeout> | null = null;

  // Mic in
  private wantMic = false;
  private mic: { ctx: AudioContext; stream: MediaStream } | null = null;

  constructor(private opts: LiveAgentOptions) {}

  connect(onEvent: (e: DemoEvent) => void) {
    this.emit = onEvent;
    this.closed = false;
    const gen = ++this.gen;
    void this.open(gen);
    return () => this.close();
  }

  ask(text: string) {
    this.lastQuestion = text;
    this.stopPlayback();
    this.send({ type: "text", text });
  }

  end() {
    this.close();
    this.emit({ type: "session.ended" });
  }

  async setMic(on: boolean) {
    this.wantMic = on;
    if (!on) return this.stopMic();
    if (this.ws?.readyState === WebSocket.OPEN) await this.startMic();
  }

  setMuted(muted: boolean) {
    if (this.gain) this.gain.gain.value = muted ? 0 : 1;
  }

  // ── Session ─────────────────────────────────────────────

  private async open(gen: number) {
    this.emit({ type: "agent.thinking" });
    try {
      // Created after the Start click, so the browser lets it play sound.
      if (!this.out || this.out.state === "closed") this.out = new AudioContext({ sampleRate: 24000 });
      this.gain = this.out.createGain();
      this.gain.connect(this.out.destination);
      void this.out.resume();

      const res = await fetch("/api/agent/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: this.opts.url, ...(this.opts.room ? { room: this.opts.room } : {}) }),
      });
      const body = (await res.json().catch(() => ({}))) as { sessionId?: string; error?: string };
      if (!res.ok || !body.sessionId) throw new Error(body.error ?? `Could not start MetaMate (HTTP ${res.status})`);

      if (this.closed || gen !== this.gen) {
        void fetch(`/api/agent/sessions/${body.sessionId}`, { method: "DELETE" });
        return;
      }
      this.sessionId = body.sessionId;

      const ws = new WebSocket(`${this.opts.wsBase}/sessions/${body.sessionId}/voice`);
      ws.binaryType = "arraybuffer";
      this.ws = ws;
      ws.onopen = () => {
        this.send({ type: "text", text: INTRO });
        if (this.wantMic) void this.startMic();
      };
      ws.onmessage = (e) => {
        if (typeof e.data === "string") this.handle(JSON.parse(e.data) as AgentWireEvent);
        else this.play(e.data as ArrayBuffer);
      };
      ws.onclose = () => {
        this.stopMic();
        if (!this.closed) this.emit({ type: "agent.error", message: "Lost the connection to MetaMate." });
      };
    } catch (err) {
      if (gen === this.gen) this.emit({ type: "agent.error", message: (err as Error).message });
    }
  }

  private close() {
    if (this.closed) return;
    this.closed = true;
    this.stopMic();
    this.stopPlayback();
    this.ws?.close();
    this.ws = null;
    void this.out?.close().catch(() => {});
    if (this.sessionId) void fetch(`/api/agent/sessions/${this.sessionId}`, { method: "DELETE" }).catch(() => {});
    this.sessionId = null;
  }

  private send(msg: object) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  // ── Agent events → our events ───────────────────────────

  private handle(ev: AgentWireEvent) {
    switch (ev.type) {
      case "frame":
        this.emit({ type: "screen.frame", data: ev.data });
        break;
      case "transcript":
        this.emit({ type: "prospect.hearing", text: ev.text });
        break;
      case "user":
        this.lastQuestion = ev.text;
        this.emit({ type: "prospect.said", text: ev.text });
        this.emit({ type: "agent.thinking" });
        break;
      case "stop_audio":
        this.stopPlayback();
        break;
      case "say":
        this.emit({ type: "agent.message", text: ev.text });
        break;
      case "action":
        this.emit({ type: "agent.action", action: toAction(ev.name, ev.args), label: describe(ev.name, ev.args) });
        break;
      case "escalate":
        this.emit({
          type: "handoff.requested",
          department: (departments as string[]).includes(ev.department) ? (ev.department as Department) : "sales",
          reason: ev.reason,
          question: this.lastQuestion || ev.reason,
          briefing: ev.briefing,
        });
        break;
      case "done": {
        // The agent speaks its closing line without a separate "say" event, so show it from the response.
        const r = ev.response ?? {};
        if (r.stopped !== "interrupted" && r.message && r.message !== r.narration?.at(-1)) {
          this.emit({ type: "agent.message", text: r.message });
        }
        this.emit({ type: "agent.done" });
        break;
      }
      case "error":
        this.emit({ type: "agent.error", message: ev.error });
        break;
    }
  }

  // ── Speech out: 24 kHz PCM chunks played back to back ───

  private play(buf: ArrayBuffer) {
    if (!this.out || !this.gain) return;
    const pcm = new Int16Array(buf);
    if (!pcm.length) return;
    const audio = this.out.createBuffer(1, pcm.length, 24000);
    const ch = audio.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
    const src = this.out.createBufferSource();
    src.buffer = audio;
    src.connect(this.gain);
    this.playAt = Math.max(this.playAt, this.out.currentTime + 0.03);
    src.start(this.playAt);
    this.playAt += audio.duration;
    this.playing.add(src);
    src.onended = () => this.playing.delete(src);

    if (!this.audioOn) {
      this.audioOn = true;
      this.emit({ type: "agent.audio", playing: true });
    }
    // Tell the page when the queued speech will have finished.
    if (this.audioTimer) clearTimeout(this.audioTimer);
    const msLeft = (this.playAt - this.out.currentTime) * 1000 + 150;
    this.audioTimer = setTimeout(() => this.audioDone(), msLeft);
  }

  private stopPlayback() {
    for (const s of this.playing) {
      try {
        s.stop();
      } catch {
        // already stopped
      }
    }
    this.playing.clear();
    this.playAt = 0;
    this.audioDone();
  }

  private audioDone() {
    if (this.audioTimer) clearTimeout(this.audioTimer);
    this.audioTimer = null;
    if (this.audioOn) {
      this.audioOn = false;
      this.emit({ type: "agent.audio", playing: false });
    }
  }

  // ── Mic in: 16 kHz PCM frames to the agent (Deepgram does the speech-to-text) ──

  private async startMic() {
    if (this.mic) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      const ctx = new AudioContext({ sampleRate: 16000 });
      await ctx.audioWorklet.addModule("/pcm-worklet.js");
      const node = new AudioWorkletNode(ctx, "pcm-capture");
      node.port.onmessage = (e) => {
        if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(e.data as ArrayBuffer);
      };
      ctx.createMediaStreamSource(stream).connect(node);
      this.mic = { ctx, stream };
    } catch (err) {
      this.wantMic = false;
      this.emit({ type: "agent.error", message: `Microphone unavailable: ${(err as Error).message}` });
    }
  }

  private stopMic() {
    this.mic?.stream.getTracks().forEach((t) => t.stop());
    void this.mic?.ctx.close().catch(() => {});
    this.mic = null;
  }
}

/** What the prospect sees while MetaMate works, e.g. "Clicking Products". */
function describe(name: string, args: Record<string, unknown>) {
  const what = String(args.element ?? args.target ?? "").trim();
  const url = String(args.url ?? "");
  switch (name) {
    case "browser_navigate":
      return `Opening ${prettyUrl(url)}`;
    case "browser_navigate_back":
      return "Going back";
    case "browser_click":
      return what ? `Clicking ${what}` : "Clicking";
    case "browser_type":
      return args.text ? `Typing “${String(args.text)}”` : "Typing";
    case "browser_hover":
      return what ? `Pointing at ${what}` : "Pointing";
    case "browser_select_option":
      return what ? `Choosing ${what}` : "Choosing an option";
    case "browser_press_key":
      return `Pressing ${String(args.key ?? "a key")}`;
    case "browser_snapshot":
      return "Looking at the page";
    case "browser_wait_for":
      return "Waiting for the page";
    default:
      return name.replace(/^browser_/, "").replace(/_/g, " ");
  }
}

function toAction(name: string, args: Record<string, unknown>): BrowserAction {
  if (name === "browser_navigate") return { type: "navigate", target: String(args.url ?? "") };
  if (name === "browser_type") return { type: "fill", target: String(args.element ?? ""), value: String(args.text ?? "") };
  return { type: "click", target: String(args.element ?? args.target ?? "") };
}

function prettyUrl(url: string) {
  try {
    const u = new URL(url);
    return u.pathname === "/" ? u.host : `${u.host}${u.pathname}`;
  } catch {
    return url || "the page";
  }
}

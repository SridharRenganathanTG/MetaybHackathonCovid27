import {
  departments,
  type BrowserAction,
  type DemoAgent,
  type DemoEvent,
  type Department,
  type PrepStage,
  type StepStatus,
} from "./types";

/**
 * The real MetaMate (metamate-agent), over its voice WebSocket.
 * Protocol (see metamate-agent/src/voice.ts):
 *   page → agent   binary 16 kHz PCM mic frames · {"type":"text"} · {"type":"interrupt"}
 *   agent → page   binary 24 kHz PCM speech · frame · transcript · user · stop_audio · say · action · escalate · done · error
 * Sessions are created through our own /api/agent/sessions proxy, so the agent needs no CORS setup.
 */

// The worklet sends a frame every 80ms; this long without one means the mic died.
const MIC_SILENT_MS = 3000;

type PrepareWire =
  | { type: "stage"; stage: PrepStage; status: "started" | "completed"; ms?: number }
  | { type: "done"; data: PrepareResult }
  | { type: "error"; error?: { code?: string; message?: string; details?: { stage?: string } } };

type PrepareResult = {
  graphId: string;
  product: {
    displayName: string;
    category: string | null;
    businessPurpose: string | null;
    signInRequired?: boolean;
  };
  readiness: { demoReady: { name: string }[]; needsAssistance: { name: string }[] };
  exploration: { pages: number };
  timings: { totalMs: number };
};

type AgentWireEvent =
  | { type: "frame"; data: string }
  | { type: "transcript"; text: string }
  | { type: "user"; text: string; startedMsAgo?: number }
  | { type: "stop_audio" }
  /** source "workflow": narration of a step whose page check passed (apps/agent/src/executor.ts). */
  | { type: "say"; text: string; filler?: boolean; source?: "workflow"; stepId?: string }
  | { type: "action"; name: string; args: Record<string, unknown>; ok: boolean }
  | { type: "escalate"; department: string; reason: string; briefing: string; escalationId?: string; joinLink?: string }
  | {
      type: "workflow.planned";
      workflowId: string;
      requirement: string;
      objectives: { text: string; coverage: string }[];
      steps: number;
      browserSteps: number;
      escalations: number;
    }
  | {
      type: "workflow.step";
      workflowId: string;
      stepId: string;
      sequence: number;
      stepType: string;
      status: StepStatus;
      capabilityName: string | null;
      detail?: string;
    }
  | {
      type: "workflow.finished";
      workflowId: string;
      outcome: string;
      verified: string[];
      failed: string[];
      skipped: string[];
      escalations: number;
      ms: number;
    }
  | {
      type: "done";
      response: { message?: string; narration?: string[]; stopped?: string };
    }
  | { type: "error"; error: string }
  /** Phase 7: the agent saw an expert connect to the LiveKit room (its own ParticipantConnected event). */
  | { type: "human.joined"; name: string; role: string; escalationId: string }
  | { type: "human.left" | "human.handback"; name: string; escalationId: string }
  | { type: "invite"; escalationId?: string; department: string; status: "sending" | "sent" | "failed" | "skipped"; via?: "calendar" | "email"; recipients?: number; reason?: string };

import type { Room } from "livekit-client";

export type LiveAgentOptions = {
  /** The product to demo. Must be a URL the agent's browser can open. */
  url: string;
  /** The product's display name, e.g. "StockPilot" */
  name?: string;
  /** Agent WebSocket base, e.g. ws://localhost:4100 */
  wsBase: string;
  /** LiveKit room: the agent publishes its browser there as a screen share, and this page plays it. */
  room?: string;
  /**
   * Graph mode (default): the discovery API prepares the product first, and MetaMate demos only what
   * its capability graph allows. Off: the original free browsing mode.
   */
  graph?: boolean;
  /** A demo account for a product behind a login. Held in memory for this session only, never stored. */
  signIn?: SignIn;
};

export type SignIn = { username: string; password: string };

export class LiveDemoAgent implements DemoAgent {
  readonly kind = "live" as const;

  private emit: (e: DemoEvent) => void = () => {};
  private ws: WebSocket | null = null;
  private sessionId: string | null = null;
  private sessionToken: string | null = null;
  private graphId: string | null = null;
  private prepAbort: AbortController | null = null;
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
  private micGen = 0; // bumped by stopMic, so a start still in flight knows it was cancelled
  private micFrameAt = 0;
  private micWatch: ReturnType<typeof setInterval> | null = null;

  // Screen over LiveKit
  private lk: Room | null = null;
  private lkVideo = false; // once LiveKit video plays, the WebSocket frames are ignored
  private department: Department = "sales";
  private expertAudio: HTMLMediaElement[] = [];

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

  /** With an expert on the call: let them hear the prospect (published to the LiveKit room). */
  async setCallMic(on: boolean) {
    if (!this.lk) throw new Error("The call isn't connected");
    await this.lk.localParticipant.setMicrophoneEnabled(on, {
      echoCancellation: true,
      noiseSuppression: true,
    });
  }

  /** The prospect's camera, published to the room. Returns the local stream for the self view. */
  async setCamera(on: boolean): Promise<MediaStream | null> {
    if (!this.lk) throw new Error("The call isn't connected");
    const pub = await this.lk.localParticipant.setCameraEnabled(on, {
      resolution: { width: 640, height: 360 },
    });
    const track = on ? pub?.track?.mediaStreamTrack : undefined;
    return track ? new MediaStream([track]) : null;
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

      // Graph mode: prepare the product once per call (React may connect twice in development).
      if (this.opts.graph && !this.graphId) {
        const prepared = await this.prepare(gen);
        if (!prepared) return; // closed, superseded or failed (the failure is already shown)
        this.graphId = prepared.graphId;
      }

      let room = this.opts.room;
      let res = await this.startSession(room);
      if (!res.ok && room && res.status !== 404) {
        // The agent couldn't join LiveKit (keys, network…): run the demo anyway, screen over the WebSocket.
        this.emit({
          type: "agent.error",
          message: "LiveKit is unavailable, so MetaMate's screen comes directly from the agent.",
        });
        room = undefined;
        res = await this.startSession(undefined);
      }
      const body = (await res.json().catch(() => ({}))) as { sessionId?: string; token?: string; error?: string };
      if (!res.ok || !body.sessionId || !body.token) {
        if (res.status === 404) this.graphId = null; // the prepared product expired: prepare again next time
        throw new Error(body.error ?? `Could not start MetaMate (HTTP ${res.status})`);
      }

      if (this.closed || gen !== this.gen) {
        void this.deleteSession(body.sessionId, body.token);
        return;
      }
      this.sessionId = body.sessionId;
      this.sessionToken = body.token;

      const ws = new WebSocket(
        `${this.opts.wsBase}/sessions/${body.sessionId}/voice?${new URLSearchParams({ token: body.token })}`,
      );
      ws.binaryType = "arraybuffer";
      this.ws = ws;
      // The agent opens the call itself as soon as this socket connects: a greeting and the first tour stop,
      // or in graph mode a greeting from the prepared product's summary and a question about what to show.
      ws.onopen = () => {
        if (this.wantMic) void this.startMic();
      };
      ws.onmessage = (e) => {
        if (typeof e.data === "string") this.handle(JSON.parse(e.data) as AgentWireEvent);
        else this.play(e.data as ArrayBuffer);
      };
      ws.onclose = () => {
        this.stopMic();
        if (!this.closed)
          this.emit({
            type: "agent.error",
            message: "Lost the connection to MetaMate.",
          });
      };

      if (room) void this.joinLiveKit(room, gen);
    } catch (err) {
      if (gen === this.gen) this.emit({ type: "agent.error", message: (err as Error).message });
    }
  }

  private startSession(room: string | undefined) {
    return fetch("/api/agent/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: this.opts.url,
        ...(this.opts.name ? { productMap: { productName: this.opts.name } } : {}),
        ...(room ? { room } : {}),
        ...(this.graphId ? { graphId: this.graphId } : {}),
      }),
    });
  }

  private deleteSession(id: string, token: string) {
    return fetch(`/api/agent/sessions/${id}`, { method: "DELETE", headers: { "x-session-token": token } }).catch(
      () => undefined,
    );
  }

  /**
   * Ask the discovery API to explore, analyse and map the product, showing each stage on the page.
   * Returns null when the call was closed or replaced, or when preparation failed (already reported).
   */
  private async prepare(gen: number): Promise<PrepareResult | null> {
    const stale = () => this.closed || gen !== this.gen;
    this.prepAbort?.abort();
    const abort = new AbortController();
    this.prepAbort = abort;
    const fail = (message: string, stage?: string) => {
      if (!stale()) this.emit({ type: "prep.failed", message, stage });
      return null;
    };
    try {
      const res = await fetch("/api/demo/prepare", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: this.opts.url,
          ...(this.opts.name ? { displayName: this.opts.name } : {}),
          ...(this.opts.signIn ? { signIn: this.opts.signIn } : {}),
        }),
        signal: abort.signal,
      });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        return fail(body.error ?? `Could not prepare the product (HTTP ${res.status})`);
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffered = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (stale()) {
          void reader.cancel();
          return null;
        }
        if (done) break;
        buffered += value;
        let nl: number;
        while ((nl = buffered.indexOf("\n")) >= 0) {
          const line = buffered.slice(0, nl).trim();
          buffered = buffered.slice(nl + 1);
          if (!line) continue;
          const ev = JSON.parse(line) as PrepareWire;
          if (ev.type === "stage") {
            this.emit({ type: "prep.stage", stage: ev.stage, status: ev.status, ms: ev.ms });
          } else if (ev.type === "error") {
            return fail(ev.error?.message ?? "Could not prepare the product", ev.error?.details?.stage);
          } else if (ev.type === "done") {
            const d = ev.data;
            this.emit({
              type: "prep.ready",
              product: {
                graphId: d.graphId,
                name: d.product.displayName,
                category: d.product.category,
                businessPurpose: d.product.businessPurpose,
                demoReady: d.readiness.demoReady.map((c) => c.name),
                needsAssistance: d.readiness.needsAssistance.map((c) => c.name),
                pages: d.exploration.pages,
                totalMs: d.timings.totalMs,
              },
            });
            return d;
          }
        }
      }
      return fail("Product preparation ended without a result");
    } catch (err) {
      if (stale()) return null;
      return fail((err as Error).message);
    } finally {
      if (this.prepAbort === abort) this.prepAbort = null;
    }
  }

  /** Join the demo's LiveKit room and play MetaMate's screen share. */
  private async joinLiveKit(roomName: string, gen: number) {
    try {
      const { Room, RoomEvent, Track } = await import("livekit-client");
      // Phase 7: with this session's token the prospect may also publish a microphone (used only while an
      // expert is in the call); without it, the token is subscribe-only as before.
      const session = this.sessionId && this.sessionToken ? { id: this.sessionId, token: this.sessionToken } : null;
      const res = await fetch(
        `/api/token?${new URLSearchParams({ room: roomName, name: "Prospect", ...(session ? { session: session.id } : {}) })}`,
        session ? { headers: { "x-session-token": session.token } } : undefined,
      );
      const body = (await res.json().catch(() => ({}))) as { token?: string; serverUrl?: string; error?: string };
      if (!res.ok || !body.token || !body.serverUrl) throw new Error(body.error ?? `LiveKit token failed (HTTP ${res.status})`);
      if (this.closed || gen !== this.gen) return;

      const room = new Room({ adaptiveStream: true, dynacast: true });
      this.lk = room;

      // Everyone speaking in the call (the expert, and this prospect once their mic is in the call), transcribed
      // by the agent (apps/agent/src/room-stt.ts). startedMsAgo puts each line in speaking order.
      room.registerTextStreamHandler("metamate.transcript", async (reader) => {
        let m: { identity?: string; name?: string; text?: string; startedMsAgo?: number };
        try {
          m = JSON.parse(await reader.readAll());
        } catch {
          return;
        }
        if (!m.text) return;
        const at = Date.now() - (m.startedMsAgo ?? 0);
        if (m.identity === room.localParticipant.identity) this.emit({ type: "prospect.said", text: m.text, at });
        else this.emit({ type: "human.message", name: m.name || "Guest", text: m.text, at });
      });

      const isScreen = (source: string, kind: string) =>
        source === Track.Source.ScreenShare && kind === Track.Kind.Video;
      // Screens shared into the room, by participant. A teammate's shared screen takes over the stage;
      // when they stop, MetaMate's browser comes back.
      const screens = new Map<string, { track: MediaStreamTrack; by?: string }>();
      const refresh = () => {
        const all = [...screens.values()];
        const pick = all.find((x) => x.by) ?? all[0];
        this.lkVideo = !!pick;
        this.emit({ type: "screen.video", stream: pick ? new MediaStream([pick.track]) : null, by: pick?.by });
      };
      const show = (
        track: { mediaStreamTrack: MediaStreamTrack },
        participant: { identity: string; name?: string },
      ) => {
        screens.set(participant.identity, {
          track: track.mediaStreamTrack,
          by: isExpert(participant) ? participant.name || participant.identity : undefined,
        });
        refresh();
      };
      const hide = (participant?: { identity: string }) => {
        if (participant) screens.delete(participant.identity);
        else screens.clear();
        refresh();
      };

      // An expert is a participant whose LiveKit identity /api/token minted for a valid escalation key
      // ("expert:" prefix, reserved for that). A display name proves nothing. Whether an expert has joined
      // is announced by the agent (human.joined / human.left events), which checks the escalation too.
      const isExpert = (p: { identity: string }) => p.identity.startsWith("expert:");

      room.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
        if (isScreen(publication.source, track.kind)) return show(track, participant);
        if (!isExpert(participant)) return;
        if (track.kind === Track.Kind.Video && publication.source === Track.Source.Camera) {
          this.emit({
            type: "human.video",
            stream: new MediaStream([track.mediaStreamTrack]),
          });
        } else if (track.kind === Track.Kind.Audio) {
          // The expert's voice: play it on this page.
          const el = track.attach();
          el.style.display = "none";
          document.body.appendChild(el);
          this.expertAudio.push(el);
        }
      });
      room.on(RoomEvent.TrackUnsubscribed, (track, publication, participant) => {
        if (isScreen(publication.source, track.kind)) return hide(participant);
        if (!isExpert(participant)) return;
        if (track.kind === Track.Kind.Video) this.emit({ type: "human.video", stream: null });
        else track.detach().forEach((el) => el.remove());
      });
      room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
        this.emit({
          type: "human.speaking",
          speaking: speakers.some(isExpert),
        });
      });
      room.on(RoomEvent.Disconnected, () => {
        if (this.lkVideo) hide();
      });

      await room.connect(body.serverUrl, body.token, { autoSubscribe: true });
      if (this.closed || gen !== this.gen) {
        void room.disconnect();
        return;
      }
      // MetaMate joined before us, so its screen share may already be there.
      for (const participant of room.remoteParticipants.values()) {
        for (const pub of participant.trackPublications.values()) {
          if (pub.track && isScreen(pub.source, pub.track.kind)) show(pub.track, participant);
        }
      }
    } catch (err) {
      // The screen keeps coming over the WebSocket, so the demo goes on.
      console.warn("LiveKit:", (err as Error).message);
    }
  }

  private close() {
    if (this.closed) return;
    this.closed = true;
    this.prepAbort?.abort();
    this.prepAbort = null;
    void this.lk?.disconnect();
    this.lk = null;
    this.expertAudio.forEach((el) => el.remove());
    this.expertAudio = [];
    this.lkVideo = false;
    if (this.micWatch) clearInterval(this.micWatch);
    this.stopMic();
    this.stopPlayback();
    this.ws?.close();
    this.ws = null;
    void this.out?.close().catch(() => {});
    if (this.sessionId && this.sessionToken) void this.deleteSession(this.sessionId, this.sessionToken);
    this.sessionId = null;
    this.sessionToken = null;
  }

  private send(msg: object) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  // ── Agent events → our events ───────────────────────────

  private handle(ev: AgentWireEvent) {
    switch (ev.type) {
      case "frame":
        if (!this.lkVideo) this.emit({ type: "screen.frame", data: ev.data });
        break;
      case "transcript":
        this.emit({ type: "prospect.hearing", text: ev.text });
        break;
      case "user":
        this.lastQuestion = ev.text;
        this.emit({ type: "prospect.said", text: ev.text, at: Date.now() - (ev.startedMsAgo ?? 0) });
        this.emit({ type: "agent.thinking" });
        break;
      case "stop_audio":
        this.stopPlayback();
        break;
      case "say":
        this.emit({ type: "agent.message", text: ev.text, verified: ev.source === "workflow" });
        break;
      case "action":
        this.emit({
          type: "agent.action",
          action: toAction(ev.name, ev.args),
          label: describe(ev.name, ev.args),
        });
        break;
      case "escalate":
        if ((departments as string[]).includes(ev.department)) this.department = ev.department as Department;
        this.emit({
          type: "handoff.requested",
          department: (departments as string[]).includes(ev.department) ? (ev.department as Department) : "sales",
          reason: ev.reason,
          question: this.lastQuestion || ev.reason,
          briefing: ev.briefing,
          escalationId: ev.escalationId,
        });
        break;
      case "workflow.planned":
        this.emit({
          type: "workflow.planned",
          workflow: {
            workflowId: ev.workflowId,
            requirement: ev.requirement,
            objectives: ev.objectives,
            steps: ev.steps,
            browserSteps: ev.browserSteps,
            escalations: ev.escalations,
          },
        });
        break;
      case "workflow.step":
        this.emit({ ...ev });
        break;
      case "workflow.finished":
        this.emit({ ...ev });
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
      case "invite":
        this.emit({ type: "handoff.invite", escalationId: ev.escalationId, invite: { status: ev.status, via: ev.via, recipients: ev.recipients, reason: ev.reason } });
        break;
      case "human.joined":
        // Reported by the agent from LiveKit's own join event. The expert needs to hear the prospect now.
        this.stopPlayback();
        this.emit({ type: "human.joined", name: ev.name, role: ev.role });
        void this.lk?.localParticipant.setMicrophoneEnabled(true).catch((err: Error) => {
          this.emit({ type: "agent.error", message: `The expert can't hear you: ${err.message}` });
        });
        break;
      case "human.left":
      case "human.handback":
        void this.lk?.localParticipant.setMicrophoneEnabled(false).catch(() => undefined);
        this.emit({ type: "human.left", name: ev.name, why: ev.type === "human.left" ? "left" : "handed_back" });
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
    const gen = ++this.micGen; // a second start, or a stop, while this one awaits wins over it
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      const ctx = new AudioContext({ sampleRate: 16000 });
      await ctx.audioWorklet.addModule("/pcm-worklet.js");
      if (gen !== this.micGen || !this.wantMic || this.mic) {
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close().catch(() => {});
        return;
      }
      const node = new AudioWorkletNode(ctx, "pcm-capture");
      node.port.onmessage = (e) => {
        this.micFrameAt = Date.now();
        if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(e.data as ArrayBuffer);
      };
      ctx.createMediaStreamSource(stream).connect(node);
      this.mic = { ctx, stream };
      this.micFrameAt = Date.now();
      // A mic can die silently (headset switched, another app took it, audio suspended): no frames for a
      // few seconds while it should be on means restart it, or MetaMate stops hearing while typing still works.
      this.micWatch ??= setInterval(() => {
        if (!this.wantMic || this.closed || this.ws?.readyState !== WebSocket.OPEN) return;
        if (this.mic && Date.now() - this.micFrameAt < MIC_SILENT_MS) return;
        console.warn("[MetaMate] microphone stopped sending audio; restarting it");
        this.stopMic();
        void this.startMic();
      }, 1000);
    } catch (err) {
      this.wantMic = false;
      this.emit({
        type: "agent.error",
        message: `Microphone unavailable: ${(err as Error).message}`,
      });
    }
  }

  private stopMic() {
    this.micGen++;
    this.mic?.stream.getTracks().forEach((t) => t.stop());
    void this.mic?.ctx.close().catch(() => {});
    this.mic = null;
    this.emit({ type: "prospect.hearing", text: "" }); // a sentence cut off here won't finish: drop its live text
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
  if (name === "browser_type")
    return {
      type: "fill",
      target: String(args.element ?? ""),
      value: String(args.text ?? ""),
    };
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

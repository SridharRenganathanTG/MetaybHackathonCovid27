"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Logo } from "@/components/brand/logo";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useSpeech } from "@/hooks/use-speech";
import { cn } from "@/lib/cn";
import { createDemoAgent } from "@/lib/demo/mock-agent";
import {
  departmentLabel,
  type AgentStatus,
  type DemoAgent,
  type DemoEvent,
  type Handoff,
  type Speaker,
  type TranscriptLine,
} from "@/lib/demo/types";
import { Composer } from "./composer";
import { AgentTile, HumanTile, ProspectTile } from "./participant-tile";
import { ProductStage } from "./product-stage";

export function CallRoom({ sessionId }: { sessionId: string }) {
  const [status, setStatus] = useState<AgentStatus>("connecting");
  const [lines, setLines] = useState<TranscriptLine[]>([]);
  const [page, setPage] = useState("login");
  const [actionLabel, setActionLabel] = useState<string | null>(null);
  const [topics, setTopics] = useState<string[]>([]);
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const [voiceOn, setVoiceOn] = useState(true);
  const [captionsOn, setCaptionsOn] = useState(true);
  const [caption, setCaption] = useState<Caption | null>(null);
  const [startedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());

  const agentRef = useRef<DemoAgent | null>(null);
  const lineId = useRef(0);
  const speechQueue = useRef<Promise<void>>(Promise.resolve());
  const voiceOnRef = useRef(voiceOn);
  const sendRef = useRef<(text: string) => void>(() => {});

  const ended = status === "ended";

  const speech = useSpeech({ onFinal: (text) => sendRef.current(text) });
  const { speak, stopSpeaking } = speech;

  // Full history is kept for the call report; the screen only shows captions.
  const addLine = useCallback((speaker: Speaker, name: string, text: string) => {
    const id = ++lineId.current;
    setLines((prev) => [...prev, { id, speaker, name, text, at: Date.now() }]);
  }, []);

  const showCaption = useCallback((speaker: Speaker, name: string, text: string) => {
    setCaption({ speaker, name, text, at: Date.now() });
  }, []);

  /** Speak agent lines one after another, never on top of each other. */
  const enqueueSpeech = useCallback(
    (text: string) => {
      speechQueue.current = speechQueue.current.then(async () => {
        if (!voiceOnRef.current) return;
        setStatus((s) => (s === "ended" ? s : "speaking"));
        // Captions follow the voice, one sentence at a time
        await speak(text, (part) => showCaption("agent", "MetaMate", part));
        setStatus((s) => (s === "speaking" ? "idle" : s));
      });
    },
    [speak, showCaption],
  );

  // Connect to the agent and react to its events.
  useEffect(() => {
    const agent = createDemoAgent(sessionId);
    agentRef.current = agent;

    const onEvent = (e: DemoEvent) => {
      switch (e.type) {
        case "agent.thinking":
          setStatus("thinking");
          break;
        case "agent.action":
          setStatus("acting");
          setActionLabel(e.label);
          if (e.action.type === "navigate") setPage(e.action.target);
          break;
        case "topic.shown":
          setTopics((t) => (t.includes(e.topic) ? t : [...t, e.topic]));
          break;
        case "agent.message":
          setActionLabel(null);
          setStatus("idle");
          addLine("agent", "MetaMate", e.text);
          if (voiceOnRef.current) enqueueSpeech(e.text);
          else showCaption("agent", "MetaMate", e.text);
          break;
        case "handoff.requested":
          setHandoff({ status: "requested", department: e.department, reason: e.reason, question: e.question });
          addLine("system", "", `Bringing in someone from ${departmentLabel[e.department]}`);
          break;
        case "human.joined":
          setHandoff((h) => (h ? { ...h, status: "joined", name: e.name, role: e.role } : h));
          addLine("system", "", `${e.name} (${e.role}) joined the call`);
          break;
        case "human.message":
          addLine("human", e.name, e.text);
          showCaption("human", e.name, e.text);
          break;
        case "session.ended":
          setActionLabel(null);
          setStatus("ended");
          break;
      }
    };

    const disconnect = agent.connect(onEvent);
    return () => {
      disconnect();
      agentRef.current = null;
    };
  }, [sessionId, addLine, enqueueSpeech, showCaption]);

  const send = useCallback(
    (text: string) => {
      if (ended) return;
      stopSpeaking(); // the prospect interrupted, so stop talking
      addLine("prospect", "You", text);
      showCaption("prospect", "You", text);
      agentRef.current?.ask(text);
    },
    [ended, addLine, showCaption, stopSpeaking],
  );

  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  useEffect(() => {
    voiceOnRef.current = voiceOn;
    if (!voiceOn) stopSpeaking();
  }, [voiceOn, stopSpeaking]);

  // Call timer
  useEffect(() => {
    if (ended) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ended]);

  function endCall() {
    stopSpeaking();
    speech.stopListening();
    agentRef.current?.end();
  }

  const statusText =
    status === "connecting"
      ? "Connecting…"
      : status === "thinking"
        ? "Thinking…"
        : status === "acting"
          ? (actionLabel ?? "Working…")
          : status === "speaking"
            ? "Speaking…"
            : status === "ended"
              ? "Call ended"
              : speech.listening
                ? "Listening"
                : "Ready";

  const captionVisible =
    captionsOn && (Boolean(speech.interim) || status === "speaking" || (caption !== null && now - caption.at < 8000));

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      {/* Top bar */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-line px-4">
        <div className="flex items-center gap-4">
          <Logo />
          <span className="hidden text-sm text-subtle sm:inline">Live demo · StockPilot</span>
        </div>
        <div className="flex items-center gap-3">
          {ended ? (
            <Badge>Ended</Badge>
          ) : (
            <Badge tone="danger" dot pulse>
              Live {formatDuration(now - startedAt)}
            </Badge>
          )}
          <Button variant="danger" size="sm" onClick={endCall} disabled={ended}>
            End call
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 gap-3 p-3">
        {/* Left: the product, as big as possible, with captions on top */}
        <section className="flex min-w-0 flex-1 flex-col gap-3">
          <div className="relative min-h-0 flex-1">
            <ProductStage page={page} actionLabel={actionLabel} />

            {handoff && (
              <div className="absolute top-14 right-4">
                <Badge tone="human" dot pulse={handoff.status === "requested"} className="px-3 py-1 text-sm shadow-panel">
                  {handoff.status === "requested"
                    ? `Bringing in ${departmentLabel[handoff.department]} with a brief`
                    : `${handoff.name} from ${handoff.role} is on the call`}
                </Badge>
              </div>
            )}

            {captionVisible && (
              <Captions text={speech.interim ? `${speech.interim}…` : (caption?.text ?? "")} />
            )}

            <button
              type="button"
              onClick={() => setCaptionsOn((c) => !c)}
              title={captionsOn ? "Turn captions off" : "Turn captions on"}
              className={cn(
                "absolute right-3 bottom-3 cursor-pointer rounded-md border px-2 py-0.5 text-xs font-bold tracking-wide transition",
                captionsOn
                  ? "border-white/80 bg-black/70 text-white"
                  : "border-line-strong bg-black/50 text-subtle line-through",
              )}
            >
              CC
            </button>
          </div>

          <div className="shrink-0">
            <Composer
              onSend={send}
              listening={speech.listening}
              sttSupported={speech.sttSupported}
              onToggleMic={speech.listening ? speech.stopListening : speech.startListening}
              voiceOn={voiceOn}
              onToggleVoice={() => setVoiceOn((v) => !v)}
              disabled={ended}
            />
            {speech.micError && <p className="mt-2 text-xs text-warning">{speech.micError}</p>}
          </div>
        </section>

        {/* Right: people in the call, kept narrow */}
        <aside className="hidden w-56 shrink-0 flex-col gap-3 overflow-y-auto lg:flex xl:w-60">
          <AgentTile speaking={status === "speaking"} statusText={statusText} />
          {handoff && (
            <HumanTile
              status={handoff.status}
              name={handoff.name}
              role={handoff.role}
              department={departmentLabel[handoff.department]}
            />
          )}
          <ProspectTile listening={speech.listening} />

          <Card className="mt-auto p-3">
            <div className="text-xs font-medium tracking-wide text-subtle uppercase">Covered so far</div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {topics.length === 0 ? (
                <span className="text-sm text-subtle">Nothing yet</span>
              ) : (
                topics.map((t) => (
                  <Badge key={t} tone="brand">
                    ✓ {t}
                  </Badge>
                ))
              )}
            </div>
          </Card>
        </aside>
      </div>

      {ended && <EndedOverlay sessionId={sessionId} />}
    </div>
  );
}

type Caption = { speaker: Speaker; name: string; text: string; at: number };

/** YouTube-style captions over the product screen: text only, with a dark outline so it reads on any background. */
function Captions({ text }: { text: string }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-12 flex justify-center px-10">
      <p className="max-w-3xl text-center text-xl leading-snug font-medium text-white [text-shadow:0_0_3px_#000,0_0_6px_#000,0_1px_2px_#000,0_0_14px_rgb(0_0_0/0.9)]">
        {text}
      </p>
    </div>
  );
}

function EndedOverlay({ sessionId }: { sessionId: string }) {
  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-canvas/80 p-6 backdrop-blur-sm">
      <Card className="w-full max-w-sm p-6 text-center shadow-panel">
        <div className="bg-brand-gradient mx-auto size-12 rounded-full shadow-glow" />
        <h2 className="mt-4 text-xl font-semibold">Thanks for joining</h2>
        <p className="mt-2 text-sm text-muted">MetaMate is putting together the report for this call.</p>
        <div className="mt-6 flex flex-col gap-2">
          <ButtonLink href={`/analytics/${sessionId}`}>View report</ButtonLink>
          <ButtonLink href="/" variant="ghost">
            Back to home
          </ButtonLink>
        </div>
      </Card>
    </div>
  );
}

function formatDuration(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(total / 60)).padStart(2, "0");
  const s = String(total % 60).padStart(2, "0");
  return `${m}:${s}`;
}

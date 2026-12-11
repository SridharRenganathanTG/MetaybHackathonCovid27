"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { LogoMark } from "@/components/brand/logo";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useSpeech } from "@/hooks/use-speech";
import { cn } from "@/lib/cn";
import { createDemoAgent, getDemoTarget, nameFromUrl, normalizeUrl, type DemoTarget } from "@/lib/demo/agent";
import type {
  AgentStatus,
  DemoAgent,
  DemoEvent,
  DemoItem,
  Handoff,
  PreparedProduct,
  Speaker,
  TranscriptLine,
  WorkflowView,
} from "@/lib/demo/types";
import { AgendaRail } from "./agenda-rail";
import { AskBar } from "./agent-dock";
import { DemoProgress, initialPrep, PrepPanel, ProductCard, type PrepState } from "./demo-progress";
import { ExpandIcon, PeopleIcon, PhoneDownIcon, SpeakerIcon } from "./icons";
import { chapters, ProductStage } from "./product-stage";
import { TeammateCard } from "./teammate-card";

type Caption = { speaker: Speaker; name: string; text: string; at: number };

/** Graph mode: the demo MetaMate planned and how far it got. */
type DemoRun = {
  workflow: WorkflowView;
  items: DemoItem[];
  step: number;
  outcome: string | null;
  /** The last line MetaMate said after its on-screen check passed. */
  narration: string | null;
};

const TERMINAL: DemoItem["status"][] = ["verified", "failed", "skipped", "escalated"];

/** Applies one executed step to the demo's capability list. */
function applyStep(run: DemoRun, e: Extract<DemoEvent, { type: "workflow.step" }>): DemoRun {
  if (e.workflowId !== run.workflow.workflowId) return run;
  const step = Math.max(run.step, e.sequence);
  const name = e.capabilityName;
  if (!name) return { ...run, step };
  const next: DemoItem["status"] =
    e.status === "started"
      ? "active"
      : e.status === "failed"
        ? "failed"
        : e.status === "skipped"
          ? "skipped"
          : e.stepType === "REQUEST_HUMAN_ASSISTANCE"
            ? "escalated"
            : e.stepType === "EXPLAIN_CAPABILITY"
              ? "verified"
              : "active";
  const items = run.items.some((i) => i.name === name) ? run.items : [...run.items, { name, status: "pending" as const }];
  return {
    ...run,
    step,
    // A finished capability keeps its result; a later step of it can only make it fail.
    items: items.map((i) =>
      i.name !== name || (TERMINAL.includes(i.status) && next !== "failed") ? i : { ...i, status: next },
    ),
  };
}

const CONTROLS_HIDE_MS = 3000;
const SPOTLIGHT_MS = 3500;

export function CallRoom({ sessionId }: { sessionId: string }) {
  const [started, setStarted] = useState(false);
  const [status, setStatus] = useState<AgentStatus>("connecting");
  const [lines, setLines] = useState<TranscriptLine[]>([]);
  const [page, setPage] = useState("login");
  const [visited, setVisited] = useState<string[]>([]);
  const [actionLabel, setActionLabel] = useState<string | null>(null);
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  // Phase 7: the expert's camera, from LiveKit, while they are in the call.
  const [expertVideo, setExpertVideo] = useState<MediaStream | null>(null);
  const [joinedAt, setJoinedAt] = useState<number | null>(null);
  const [voiceOn, setVoiceOn] = useState(true);
  const [captionsOn, setCaptionsOn] = useState(true);
  const [caption, setCaption] = useState<Caption | null>(null);
  const [ready, setReady] = useState(false);
  const [spotlight, setSpotlight] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [startedAt, setStartedAt] = useState(0);
  const [now, setNow] = useState(0);
  // Live agent only
  const [live, setLive] = useState(false);
  const [frame, setFrame] = useState<string | null>(null);
  const [video, setVideo] = useState<MediaStream | null>(null);
  const [hearing, setHearing] = useState("");
  const [micOn, setMicOn] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [target, setTarget] = useState<DemoTarget | null>(null);
  // Graph mode only
  const [prep, setPrep] = useState<PrepState | null>(null);
  const [product, setProduct] = useState<PreparedProduct | null>(null);
  const [demo, setDemo] = useState<DemoRun | null>(null);

  const agentRef = useRef<DemoAgent | null>(null);
  const lineId = useRef(0);
  const speechQueue = useRef<Promise<void>>(Promise.resolve());
  const voiceOnRef = useRef(voiceOn);
  const sendRef = useRef<(text: string) => void>(() => {});
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const spotTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const errorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const agentAudio = useRef(false);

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

  /** Speak agent lines one after another; captions follow the voice one sentence at a time. */
  const enqueueSpeech = useCallback(
    (text: string) => {
      speechQueue.current = speechQueue.current.then(async () => {
        if (!voiceOnRef.current) return;
        setStatus((s) => (s === "ended" ? s : "speaking"));
        await speak(text, (part) => showCaption("agent", "MetaMate", part));
        setStatus((s) => (s === "speaking" ? "idle" : s));
      });
    },
    [speak, showCaption],
  );

  const flashSpotlight = useCallback(() => {
    if (spotTimer.current) clearTimeout(spotTimer.current);
    setSpotlight(true);
    spotTimer.current = setTimeout(() => setSpotlight(false), SPOTLIGHT_MS);
  }, []);

  const showError = useCallback((message: string) => {
    setErrorText(message);
    if (errorTimer.current) clearTimeout(errorTimer.current);
    errorTimer.current = setTimeout(() => setErrorText(null), 8000);
  }, []);

  // Connect to the agent once the prospect presses Start (the agent itself is created inside that click).
  useEffect(() => {
    const agent = agentRef.current;
    if (!started || !agent) return;
    const isLive = agent.kind === "live";

    const onEvent = (e: DemoEvent) => {
      switch (e.type) {
        case "agent.thinking":
          setStatus((s) => (s === "ended" ? s : "thinking"));
          break;
        case "agent.action": {
          setStatus((s) => (s === "ended" ? s : agentAudio.current ? s : "acting"));
          setReady(true);
          setActionLabel(e.label);
          // Mock: targets are page ids. Live: match the URL or the clicked element to an agenda chapter.
          const actionTarget = "target" in e.action ? e.action.target.toLowerCase() : "";
          const target = isLive
            ? chapters.find(
                (c) =>
                  actionTarget.includes(`/${c.id}`) ||
                  `${actionTarget} ${e.label.toLowerCase()}`.includes(c.label.toLowerCase()),
              )?.id
            : e.action.type === "navigate"
              ? e.action.target
              : undefined;
          if (target) {
            setPage(target);
            if (target !== "login") setVisited((v) => (v.includes(target) ? v : [...v, target]));
          }
          break;
        }
        case "topic.shown":
          flashSpotlight();
          break;
        case "agent.message":
          setActionLabel(null);
          addLine("agent", "MetaMate", e.text);
          if (e.verified) setDemo((d) => (d ? { ...d, narration: e.text } : d));
          if (isLive) {
            // The live agent speaks with its own voice; we only show the words.
            showCaption("agent", "MetaMate", e.text);
          } else {
            setStatus("idle");
            if (voiceOnRef.current) enqueueSpeech(e.text);
            else showCaption("agent", "MetaMate", e.text);
          }
          break;
        case "agent.done":
          setActionLabel(null);
          setStatus((s) => (s === "ended" ? s : agentAudio.current ? "speaking" : "idle"));
          break;
        case "agent.audio":
          agentAudio.current = e.playing;
          setStatus((s) => (s === "ended" ? s : e.playing ? "speaking" : s === "speaking" ? "idle" : s));
          break;
        case "agent.error":
          showError(e.message);
          setStatus((s) => (s === "ended" ? s : agentAudio.current ? s : "idle"));
          break;
        case "screen.frame":
          setFrame(e.data);
          setReady(true);
          break;
        case "screen.video":
          setVideo(e.stream);
          if (e.stream) setReady(true);
          break;
        case "prospect.hearing":
          setHearing(e.text);
          break;
        case "prospect.said":
          setHearing("");
          addLine("prospect", "You", e.text);
          showCaption("prospect", "You", e.text);
          break;
        case "handoff.requested":
          // Only a "human.joined" event (from a collaboration service) may say someone joined.
          setHandoff((h) =>
            h?.status === "joined" ? h : { status: "requested", department: e.department, reason: e.reason, question: e.question },
          );
          addLine("system", "", `Requested a ${e.department} colleague${e.briefing ? `: ${e.briefing}` : ""}`);
          break;
        case "prep.stage":
          setPrep((p) => {
            const base = p ?? initialPrep();
            return {
              ...base,
              stages: { ...base.stages, [e.stage]: { status: e.status === "started" ? "running" : "done", ms: e.ms } },
            };
          });
          break;
        case "prep.ready":
          setPrep(null);
          setProduct(e.product);
          addLine(
            "system",
            "",
            `Prepared ${e.product.name}: ${e.product.demoReady.length} capabilities ready to show, ${e.product.needsAssistance.length} need a colleague`,
          );
          break;
        case "prep.failed":
          setPrep((p) => ({ ...(p ?? initialPrep()), failed: { message: e.message, stage: e.stage } }));
          setStatus((s) => (s === "ended" ? s : "idle"));
          break;
        case "workflow.planned":
          setDemo({ workflow: e.workflow, items: [], step: 0, outcome: null, narration: null });
          addLine("system", "", `Planned a demo: ${e.workflow.requirement}`);
          break;
        case "workflow.step":
          setDemo((d) => (d ? applyStep(d, e) : d));
          break;
        case "workflow.finished":
          setDemo((d) => {
            if (!d || d.workflow.workflowId !== e.workflowId) return d;
            const result = (name: string): DemoItem["status"] | null =>
              e.failed.includes(name) ? "failed" : e.skipped.includes(name) ? "skipped" : e.verified.includes(name) ? "verified" : null;
            return {
              ...d,
              outcome: e.outcome,
              items: d.items.map((i) => {
                const r = result(i.name);
                return r ? { ...i, status: r } : i.status === "active" ? { ...i, status: "pending" } : i;
              }),
            };
          });
          addLine(
            "system",
            "",
            `Demo ${e.outcome}: ${e.verified.length} shown, ${e.failed.length} failed, ${e.skipped.length} skipped, ${e.escalations} for a colleague`,
          );
          break;
        case "human.joined":
          setHandoff((h) => (h ? { ...h, status: "joined", name: e.name, role: e.role } : h));
          setJoinedAt(Date.now());
          addLine("system", "", `${e.name} (${e.role}) joined`);
          break;
        case "human.left":
          // Phase 7: the expert handed back or left; MetaMate has the floor again.
          setHandoff(null);
          setExpertVideo(null);
          addLine("system", "", e.why === "left" ? `${e.name} left the call` : `${e.name} handed the call back to MetaMate`);
          break;
        case "human.video":
          setExpertVideo(e.stream);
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

    return agent.connect(onEvent);
  }, [started, addLine, enqueueSpeech, showCaption, flashSpotlight, showError]);

  const send = useCallback(
    (text: string) => {
      if (ended || !agentRef.current) return;
      if (agentRef.current.kind === "mock") stopSpeaking(); // the prospect interrupted, so stop talking
      addLine("prospect", "You", text);
      showCaption("prospect", "You", text);
      agentRef.current.ask(text);
    },
    [ended, addLine, showCaption, stopSpeaking],
  );

  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  useEffect(() => {
    voiceOnRef.current = voiceOn;
    agentRef.current?.setMuted?.(!voiceOn);
    if (!voiceOn) stopSpeaking();
  }, [voiceOn, stopSpeaking]);

  // Call timer
  useEffect(() => {
    if (!started || ended) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [started, ended]);

  // Which product and agent this page uses (read from the URL, so only in the browser)
  // (After the first paint: the server render has no URL to read, so both renders must match first.)
  useEffect(() => {
    const frame = requestAnimationFrame(() => setTarget(getDemoTarget()));
    return () => cancelAnimationFrame(frame);
  }, []);

  // Track real full screen (the prospect can leave it with Esc)
  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // Controls fade out when the mouse is still, like a video player
  const wakeControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setControlsVisible(false), CONTROLS_HIDE_MS);
  }, []);

  useEffect(() => {
    if (!started) return;
    // Controls start visible; arm the timer that fades them out (wakeControls() brings them back).
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setControlsVisible(false), CONTROLS_HIDE_MS);
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      if (spotTimer.current) clearTimeout(spotTimer.current);
    };
  }, [started]);

  function start(withMic: boolean, chosenUrl?: string) {
    // Must run inside the click: browsers only allow full screen and sound after a user gesture.
    void document.documentElement.requestFullscreen?.().catch(() => {});
    const chosen = chosenUrl ? { url: chosenUrl, name: nameFromUrl(chosenUrl) } : undefined;
    if (chosen) setTarget((t) => (t ? { ...t, ...chosen } : t));
    const agent = createDemoAgent(sessionId, chosen);
    agentRef.current = agent;
    setLive(agent.kind === "live");
    if (agent.kind === "mock" && "speechSynthesis" in window) {
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(""));
    }
    const t = Date.now();
    setStartedAt(t);
    setNow(t);
    setStarted(true);
    if (withMic) {
      if (agent.kind === "live") {
        setMicOn(true);
        void agent.setMic?.(true);
      } else {
        speech.startListening();
      }
    }
  }

  function toggleMic() {
    const agent = agentRef.current;
    if (agent?.kind === "live") {
      const next = !micOn;
      setMicOn(next);
      void agent.setMic?.(next);
    } else if (speech.listening) {
      speech.stopListening();
    } else {
      speech.startListening();
    }
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen?.().catch(() => {});
  }

  function endCall() {
    stopSpeaking();
    speech.stopListening();
    setMicOn(false);
    if (document.fullscreenElement) void document.exitFullscreen();
    agentRef.current?.end();
  }

  // Live mode: Deepgram (on the agent) listens. Mock mode: the browser's own speech recognition.
  const listening = live ? micOn : speech.listening;
  const interim = live ? hearing : speech.interim;
  const micSupported = live || speech.sttSupported;

  /** Prep failed: go back to the start screen (closing this agent connection) so the prospect can retry. */
  function retry() {
    setPrep(null);
    setProduct(null);
    setDemo(null);
    setErrorText(null);
    setReady(false);
    setStatus("connecting");
    setStarted(false);
  }

  const productName = product?.name ?? target?.name ?? "StockPilot";
  // Graph mode: the agenda is what the capability graph says can be shown (and how each went).
  // Otherwise it lists StockPilot's sections, which only make sense when StockPilot is the product.
  const graphChapters = product ? product.demoReady.slice(0, 6).map((name) => ({ id: name, label: name })) : null;
  const itemStatus = (name: string) => demo?.items.find((i) => i.name === name)?.status;
  const showAgenda = graphChapters ? graphChapters.length > 0 : productName === "StockPilot";

  if (!started) return <StartGate onStart={start} micSupported={true} target={target} />;

  const statusText =
    status === "connecting"
      ? "Connecting"
      : status === "thinking"
        ? "Thinking…"
        : status === "acting"
          ? `${actionLabel ?? "Working"}…`
          : status === "speaking"
            ? "Speaking"
            : status === "ended"
              ? "Call ended"
              : listening
                ? "Listening"
                : "Ready";

  // Who the ask bar shows: you while you talk, MetaMate while it works, otherwise whoever spoke last.
  const agentBusy = status === "connecting" || status === "thinking" || status === "acting" || status === "speaking";
  const fresh = caption !== null && now - caption.at < 8000;
  const lastSpeaker = caption && caption.speaker !== "system" ? caption.speaker : null;
  const barSpeaker: "agent" | "human" | "prospect" = interim
    ? "prospect"
    : !agentBusy && fresh && lastSpeaker
      ? lastSpeaker
      : "agent";
  const barName =
    barSpeaker === "prospect" ? "You" : barSpeaker === "human" ? `${handoff?.name ?? "Teammate"} · ${handoff?.role ?? ""}` : "MetaMate";
  const barStatus = barSpeaker === "agent" ? statusText : barSpeaker === "human" ? "Speaking" : interim ? "Speaking" : "Asked";
  const barActive = barSpeaker === "agent" ? status === "speaking" : barSpeaker === "prospect" ? Boolean(interim) : fresh;
  const barCaption = !captionsOn
    ? null
    : interim
      ? `${interim}…`
      : caption && caption.speaker === barSpeaker && (fresh || status === "speaking")
        ? caption.text
        : null;

  const showChrome = controlsVisible || !ready || ended;
  const cardCompact = joinedAt !== null && now - joinedAt > 6000;

  return (
    <div
      className={cn("relative h-dvh w-full overflow-hidden bg-canvas", !showChrome && "cursor-none")}
      onMouseMove={wakeControls}
      onTouchStart={wakeControls}
    >
      {/* The product, edge to edge */}
      <ProductStage
        page={page}
        actionLabel={actionLabel}
        ready={ready}
        spotlight={spotlight}
        frame={live ? frame : undefined}
        video={live ? video : undefined}
      />

      {/* Top controls: fade in on mouse move */}
      <div
        className={cn(
          "absolute inset-x-0 top-0 z-30 flex items-start justify-between gap-4 bg-gradient-to-b from-canvas/90 via-canvas/40 to-transparent p-4 pb-10 transition duration-300",
          showChrome ? "opacity-100" : "pointer-events-none -translate-y-2 opacity-0",
        )}
      >
        <div className="flex items-center gap-2 rounded-full border border-line bg-canvas/85 py-1.5 pr-3 pl-1.5 shadow-panel backdrop-blur-xl">
          <LogoMark className="size-6" />
          <span className="text-sm font-semibold">{productName} demo</span>
          {ended ? (
            <Badge>Ended</Badge>
          ) : (
            <Badge tone="danger" dot pulse>
              {formatDuration(now - startedAt)}
            </Badge>
          )}
        </div>

        <div className={showAgenda ? "hidden lg:block" : "hidden"}>
          {graphChapters ? (
            <AgendaRail
              chapters={graphChapters}
              current={graphChapters.find((c) => itemStatus(c.id) === "active")?.id ?? ""}
              visited={graphChapters.filter((c) => itemStatus(c.id) === "verified").map((c) => c.id)}
              disabled={ended || status === "connecting"}
              onPick={(c) => send(`Show me ${c.label}`)}
            />
          ) : (
            <AgendaRail
              chapters={chapters}
              current={page}
              visited={visited}
              disabled={ended || !ready}
              onPick={(c) => send(`Show me ${c.label}`)}
            />
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-full border border-line bg-canvas/85 p-1 shadow-panel backdrop-blur-xl">
            <IconButton
              title={captionsOn ? "Turn captions off" : "Turn captions on"}
              active={captionsOn}
              onClick={() => setCaptionsOn((c) => !c)}
            >
              <span className="rounded-[4px] border-[1.5px] border-current px-0.5 text-[10px] leading-none font-bold">CC</span>
            </IconButton>
            <IconButton
              title={voiceOn ? "Mute MetaMate's voice" : "Unmute MetaMate's voice"}
              active={voiceOn}
              onClick={() => setVoiceOn((v) => !v)}
            >
              <SpeakerIcon off={!voiceOn} className="size-[18px]" />
            </IconButton>
            <IconButton title={fullscreen ? "Exit full screen" : "Full screen"} active={fullscreen} onClick={toggleFullscreen}>
              <ExpandIcon className="size-[18px]" />
            </IconButton>
          </div>

          <Button
            variant="human"
            className="h-10 rounded-full"
            disabled={ended || handoff !== null}
            onClick={() => send("I'd like to talk to an expert from your team.")}
            title="Bring a real person from the team into this call, now"
          >
            <PeopleIcon className="size-[18px]" />
            {handoff?.status === "joined" ? `${handoff.name} is here` : handoff ? "Expert requested" : "Bring in an expert"}
          </Button>

          <Button variant="danger" className="h-10 rounded-full" onClick={endCall} disabled={ended}>
            <PhoneDownIcon className="size-[18px]" />
            End
          </Button>
        </div>
      </div>

      {/* Graph mode: preparing the product, then what it is and how the planned demo goes */}
      {prep && (
        <div className="absolute inset-0 z-20 flex items-center justify-center p-6">
          <PrepPanel prep={prep} productName={productName} onRetry={retry} />
        </div>
      )}
      {(product || demo) && (
        <div className="absolute top-20 left-4 z-30 hidden flex-col gap-2 md:flex">
          {product && showChrome && <ProductCard product={product} />}
          {demo && (
            <DemoProgress
              workflow={demo.workflow}
              items={demo.items}
              step={demo.step}
              outcome={demo.outcome}
              narration={demo.narration}
            />
          )}
        </div>
      )}

      {/* Teammate requested or joined */}
      {handoff && (
        <div className="absolute top-20 right-4 z-30">
          <TeammateCard handoff={handoff} compact={cardCompact && !expertVideo} video={expertVideo} />
        </div>
      )}

      {/* Floating ask bar */}
      <div className="pointer-events-none absolute inset-x-0 bottom-5 z-30 flex flex-col items-center gap-2 px-6">
        {(errorText ?? (live ? null : speech.micError)) && (
          <p className="pointer-events-auto rounded-full border border-warning/30 bg-canvas/95 px-3 py-1 text-xs text-warning shadow-panel backdrop-blur">
            {errorText ?? speech.micError}
          </p>
        )}
        <div className="pointer-events-auto flex w-full justify-center">
          <AskBar
            speakerName={barName}
            speakerTone={barSpeaker}
            statusText={barStatus}
            active={barActive}
            caption={barCaption}
            handoff={handoff}
            listening={listening}
            sttSupported={micSupported}
            onToggleMic={toggleMic}
            onSend={send}
            disabled={ended}
          />
        </div>
      </div>

      {ended && <EndedOverlay sessionId={sessionId} lines={lines.length} />}
    </div>
  );
}

/**
 * First screen. With the real agent, the prospect can paste any product's URL; MetaMate explores it and
 * gives a guided walkthrough. One click starts it in full screen (browsers need a click for full screen and sound).
 */
function StartGate({
  onStart,
  micSupported,
  target,
}: {
  onStart: (withMic: boolean, url?: string) => void;
  micSupported: boolean;
  target: DemoTarget | null;
}) {
  const [withMic, setWithMic] = useState(true);
  const [urlInput, setUrlInput] = useState<string | null>(null); // null = untouched, use the default
  const [error, setError] = useState<string | null>(null);

  const live = target?.mode === "live";
  const defaultUrl = target?.url ?? "";
  const typed = urlInput ?? defaultUrl;
  const parsed = normalizeUrl(typed);
  const productName = live ? (parsed ? nameFromUrl(parsed) : "your product") : (target?.name ?? "StockPilot");

  function go() {
    if (!live) return onStart(withMic && micSupported);
    if (!parsed) {
      setError("Enter a full website address, like https://your-product.com");
      return;
    }
    onStart(withMic && micSupported, parsed);
  }

  return (
    <div className="bg-aurora relative flex min-h-dvh flex-col items-center justify-center overflow-hidden px-6 py-12 text-center">
      <div className="bg-grid pointer-events-none absolute inset-0 [mask-image:radial-gradient(60%_50%_at_50%_45%,black,transparent)]" />

      <div className="relative">
        <span className="absolute -inset-8 animate-ping rounded-full bg-brand/10 [animation-duration:2.4s]" />
        <span className="absolute -inset-10 rounded-full bg-brand/20 blur-3xl" />
        <LogoMark className="relative size-24" />
      </div>

      <h1 className="relative mt-8 text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
        Your live demo of <span className="text-gradient">{productName}</span>
      </h1>
      <p className="relative mt-4 max-w-xl text-lg text-pretty text-muted">
        {live
          ? "Paste any product's website. MetaMate explores it, walks you through it in plain business terms, and answers your questions live."
          : "MetaMate will walk you through the real product. Ask anything as you go, and bring in a person from the team whenever you want."}
      </p>

      <form
        className="relative mt-8 flex w-full max-w-xl flex-col items-center gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
      >
        {live && (
          <div className="w-full text-left">
            <label htmlFor="demo-url" className="mb-1.5 block text-sm font-medium text-fg">
              Product website
            </label>
            <div
              className={cn(
                "flex items-center gap-2 rounded-2xl border bg-canvas/90 p-1.5 pl-4 shadow-panel backdrop-blur transition focus-within:border-brand",
                error ? "border-danger/60" : "border-line-strong",
              )}
            >
              <svg viewBox="0 0 24 24" className="size-5 shrink-0 text-subtle" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9s1.3-6.3 3.8-9z" />
              </svg>
              <input
                id="demo-url"
                type="text"
                inputMode="url"
                autoComplete="url"
                spellCheck={false}
                value={typed}
                onChange={(e) => {
                  setUrlInput(e.target.value);
                  setError(null);
                }}
                placeholder="https://your-product.com"
                className="h-11 min-w-0 flex-1 bg-transparent text-base text-fg placeholder:text-subtle focus:outline-none"
              />
              {urlInput !== null && urlInput !== defaultUrl && (
                <button
                  type="button"
                  onClick={() => {
                    setUrlInput(null);
                    setError(null);
                  }}
                  className="shrink-0 cursor-pointer rounded-lg px-2.5 py-1.5 text-xs text-muted hover:bg-surface-2 hover:text-fg"
                >
                  Use StockPilot
                </button>
              )}
            </div>
            <p className={cn("mt-1.5 text-xs", error ? "text-danger" : "text-subtle")}>
              {error ?? "Works best with public sites or a demo account. MetaMate stays on this site and never clicks pay or delete."}
            </p>
          </div>
        )}

        <Button type="submit" size="lg" className="h-14 rounded-full px-10 text-lg">
          {live ? "Start walkthrough" : "Start demo"}
        </Button>

        <label className="flex cursor-pointer items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            checked={withMic && micSupported}
            disabled={!micSupported}
            onChange={(e) => setWithMic(e.target.checked)}
            className="size-4 accent-[var(--color-brand)]"
          />
          {micSupported ? "Talk with my microphone" : "Voice needs Chrome. You can type your questions."}
        </label>
      </form>

      <p className="relative mt-8 text-xs text-subtle">Opens in full screen · Turn your sound on · Press Esc to leave full screen</p>
    </div>
  );
}

function IconButton({
  title,
  active,
  onClick,
  children,
}: {
  title: string;
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className={cn(
        "flex size-8 cursor-pointer items-center justify-center rounded-full transition",
        active ? "bg-surface-3 text-fg" : "text-muted hover:bg-surface-2 hover:text-fg",
      )}
    >
      {children}
    </button>
  );
}

function EndedOverlay({ sessionId, lines }: { sessionId: string; lines: number }) {
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-canvas/80 p-6 backdrop-blur-sm">
      <Card className="w-full max-w-sm p-6 text-center shadow-panel">
        <div className="bg-brand-gradient mx-auto size-12 rounded-full shadow-glow" />
        <h2 className="mt-4 text-xl font-semibold">Thanks for joining</h2>
        <p className="mt-2 text-sm text-muted">
          MetaMate is putting together the report for this call{lines > 0 ? ` (${lines} moments captured)` : ""}.
        </p>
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

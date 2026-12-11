"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { LogoMark } from "@/components/brand/logo";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useSpeech } from "@/hooks/use-speech";
import { cn } from "@/lib/cn";
import { createDemoAgent, getDemoTarget, nameFromUrl, normalizeUrl, type DemoTarget } from "@/lib/demo/agent";
import type { AgentStatus, DemoAgent, DemoEvent, Handoff, Speaker, TranscriptLine } from "@/lib/demo/types";
import { AgendaRail } from "./agenda-rail";
import { AskBar } from "./agent-dock";
import { ExpandIcon, PeopleIcon, PhoneDownIcon, SpeakerIcon } from "./icons";
import { chapters, ProductStage } from "./product-stage";
import { saveReport, type CallReport } from "@/lib/demo/report";
import { CallPanel } from "./call-panel";
import { TeammateCard } from "./teammate-card";

type Caption = { speaker: Speaker; name: string; text: string; at: number };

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
  // Once an expert joins: their video, and the prospect's own mic and camera on the call
  const [expertVideo, setExpertVideo] = useState<MediaStream | null>(null);
  const [expertSpeaking, setExpertSpeaking] = useState(false);
  const [callMicOn, setCallMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [selfVideo, setSelfVideo] = useState<MediaStream | null>(null);
  const localCam = useRef<MediaStream | null>(null);
  // For the call report
  const [shown, setShown] = useState<string[]>([]);
  const handoffLog = useRef<CallReport["handoff"]>(undefined);
  const reportSaved = useRef(false);
  // Latest call facts for the expert's brief (read inside the event handler)
  const briefFacts = useRef({ shown: [] as string[], startedAt: 0, product: "StockPilot" });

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
          // For the report: the agenda chapter if we know it, otherwise what MetaMate did.
          const shownAs = target ? chapters.find((c) => c.id === target)?.label : e.label;
          if (shownAs && target !== "login") setShown((v) => (v.includes(shownAs) ? v : [...v, shownAs]));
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
          setHandoff({
            status: "requested",
            department: e.department,
            reason: e.reason,
            question: e.question,
          });
          handoffLog.current = { department: e.department, question: e.question, requestedAt: Date.now() };
          // The brief the expert reads on their invite page before joining.
          void fetch(`/api/briefs/${encodeURIComponent(sessionId)}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              department: e.department,
              question: e.question,
              reason: e.reason,
              notes: e.briefing,
              seen: briefFacts.current.shown,
              product: briefFacts.current.product,
              callStartedAt: briefFacts.current.startedAt || undefined,
            }),
          }).catch(() => {});
          addLine("system", "", `Bringing in ${e.department}${e.briefing ? `: ${e.briefing}` : ""}`);
          break;
        case "human.joined":
          handoffLog.current = {
            ...(handoffLog.current ?? { department: "sales", question: "Joined the call", requestedAt: Date.now() }),
            name: e.name,
            joinedAt: Date.now(),
          };
          // The expert can join before MetaMate asked for them (e.g. from the invite link), so make a handoff if there is none.
          setHandoff((h) =>
            h
              ? { ...h, status: "joined", name: e.name, role: e.role }
              : {
                  status: "joined",
                  department: "sales",
                  reason: "",
                  question: "Joined the call",
                  name: e.name,
                  role: e.role,
                },
          );
          if (isLive) {
            // From now on the prospect talks to the expert: the mic goes to the call instead of to MetaMate.
            const a = agentRef.current;
            setMicOn(false);
            void a?.setMic?.(false);
            a?.setCallMic?.(true)
              .then(() => setCallMicOn(true))
              .catch((err: Error) => showError(`Couldn't share your mic: ${err.message}`));
          }
          setJoinedAt(Date.now());
          addLine("system", "", `${e.name} (${e.role}) joined`);
          break;
        case "human.video":
          setExpertVideo(e.stream);
          break;
        case "human.speaking":
          setExpertSpeaking(e.speaking);
          break;
        case "human.left":
          setHandoff((h) => {
            if (h?.name) addLine("system", "", `${h.name} left the call`);
            return null;
          });
          setExpertVideo(null);
          setExpertSpeaking(false);
          setJoinedAt(null);
          setCallMicOn(false);
          void agentRef.current?.setCallMic?.(false).catch(() => {});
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
  }, [started, sessionId, addLine, enqueueSpeech, showCaption, flashSpotlight, showError]);

  useEffect(() => {
    briefFacts.current = { shown, startedAt, product: target?.name ?? "StockPilot" };
  }, [shown, startedAt, target]);

  // When the call ends, save what happened so "View report" can show it.
  useEffect(() => {
    if (!ended || reportSaved.current || !startedAt) return;
    reportSaved.current = true;
    saveReport({
      sessionId,
      product: target?.name ?? "StockPilot",
      url: live ? target?.url : undefined,
      startedAt,
      endedAt: Date.now(),
      lines,
      shown,
      handoff: handoffLog.current,
    });
  }, [ended, sessionId, target, live, startedAt, lines, shown]);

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
  useEffect(() => {
    setTarget(getDemoTarget());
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
    wakeControls();
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      if (spotTimer.current) clearTimeout(spotTimer.current);
    };
  }, [started, wakeControls]);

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

  /** Panel mic: live, it's heard by the expert on the call; mock, it's the same mic as before. */
  function toggleCallMic() {
    const agent = agentRef.current;
    if (agent?.kind !== "live") return toggleMic();
    const next = !callMicOn;
    setCallMicOn(next);
    agent.setCallMic?.(next).catch((err: Error) => {
      setCallMicOn(!next);
      showError(`Mic: ${err.message}`);
    });
  }

  async function toggleCamera() {
    const next = !camOn;
    try {
      const agent = agentRef.current;
      if (agent?.setCamera) {
        setSelfVideo(await agent.setCamera(next)); // live: published to the call
      } else if (next) {
        localCam.current = await navigator.mediaDevices.getUserMedia({
          video: { width: 640, height: 360 },
        });
        setSelfVideo(localCam.current);
      } else {
        stopLocalCam();
      }
      setCamOn(next);
    } catch (err) {
      showError(`Camera unavailable: ${(err as Error).message}`);
    }
  }

  function stopLocalCam() {
    localCam.current?.getTracks().forEach((t) => t.stop());
    localCam.current = null;
    setSelfVideo(null);
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen?.().catch(() => {});
  }

  function endCall() {
    stopSpeaking();
    speech.stopListening();
    setMicOn(false);
    setCallMicOn(false);
    setCamOn(false);
    stopLocalCam();
    if (document.fullscreenElement) void document.exitFullscreen();
    agentRef.current?.end();
  }

  // Live mode: Deepgram (on the agent) listens. Mock mode: the browser's own speech recognition.
  const listening = live ? micOn : speech.listening;
  const interim = live ? hearing : speech.interim;
  const micSupported = live || speech.sttSupported;

  const productName = target?.name ?? "StockPilot";
  // The agenda lists StockPilot's sections, so it only makes sense when StockPilot is the product.
  const showAgenda = productName === "StockPilot";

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
  // Long captions are paged two lines at a time, so keep them up long enough to read every page.
  const captionMs = caption ? Math.max(8000, (caption.text.split(/\s+/).length / 2.6) * 1000 + 2500) : 0;
  const fresh = caption !== null && now - caption.at < captionMs;
  const lastSpeaker = caption && caption.speaker !== "system" ? caption.speaker : null;
  const barSpeaker: "agent" | "human" | "prospect" = interim
    ? "prospect"
    : !agentBusy && fresh && lastSpeaker
      ? lastSpeaker
      : "agent";
  const barName =
    barSpeaker === "prospect"
      ? "You"
      : barSpeaker === "human"
        ? `${handoff?.name ?? "Teammate"} · ${handoff?.role ?? ""}`
        : "MetaMate";
  const barStatus =
    barSpeaker === "agent" ? statusText : barSpeaker === "human" ? "Speaking" : interim ? "Speaking" : "Asked";
  const barActive =
    barSpeaker === "agent" ? status === "speaking" : barSpeaker === "prospect" ? Boolean(interim) : fresh;
  const barCaption = !captionsOn
    ? null
    : interim
      ? `${interim}…`
      : caption && caption.speaker === barSpeaker && (fresh || status === "speaking")
        ? caption.text
        : null;

  const showChrome = controlsVisible || !ready || ended;
  const cardCompact = joinedAt !== null && now - joinedAt > 6000;
  const split = handoff?.status === "joined";

  return (
    <div
      className={cn("relative h-dvh w-full overflow-hidden bg-canvas", !showChrome && "cursor-none")}
      onMouseMove={wakeControls}
      onTouchStart={wakeControls}
    >
      {/* The product: full width, or on the left once an expert joins */}
      <div
        className={cn("absolute inset-y-0 left-0 transition-[right] duration-500", split ? "right-[21rem]" : "right-0")}
      >
        <ProductStage
          page={page}
          actionLabel={actionLabel}
          ready={ready}
          spotlight={spotlight}
          frame={live ? frame : undefined}
          video={live ? video : undefined}
        />
      </div>

      {/* The expert and you, with your mic and camera */}
      {split && handoff && (
        <div className="absolute top-16 right-4 bottom-4 z-20 w-80">
          <CallPanel
            handoff={handoff}
            expertVideo={expertVideo}
            expertSpeaking={expertSpeaking}
            selfVideo={selfVideo}
            micOn={live ? callMicOn : listening}
            camOn={camOn}
            onToggleMic={toggleCallMic}
            onToggleCamera={() => void toggleCamera()}
            disabled={ended}
          />
        </div>
      )}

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
          <AgendaRail
            chapters={chapters}
            current={page}
            visited={visited}
            disabled={ended || !ready}
            onPick={(c) => send(`Show me ${c.label}`)}
          />
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-full border border-line bg-canvas/85 p-1 shadow-panel backdrop-blur-xl">
            <IconButton
              title={captionsOn ? "Turn captions off" : "Turn captions on"}
              active={captionsOn}
              onClick={() => setCaptionsOn((c) => !c)}
            >
              <span className="rounded-[4px] border-[1.5px] border-current px-0.5 text-[10px] leading-none font-bold">
                CC
              </span>
            </IconButton>
            <IconButton
              title={voiceOn ? "Mute MetaMate's voice" : "Unmute MetaMate's voice"}
              active={voiceOn}
              onClick={() => setVoiceOn((v) => !v)}
            >
              <SpeakerIcon off={!voiceOn} className="size-[18px]" />
            </IconButton>
            <IconButton
              title={fullscreen ? "Exit full screen" : "Full screen"}
              active={fullscreen}
              onClick={toggleFullscreen}
            >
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
            {handoff?.status === "joined" ? `${handoff.name} is here` : handoff ? "Joining…" : "Bring in an expert"}
          </Button>

          <Button variant="danger" className="h-10 rounded-full" onClick={endCall} disabled={ended}>
            <PhoneDownIcon className="size-[18px]" />
            End
          </Button>
        </div>
      </div>

      {/* Teammate joining */}
      {handoff && !split && (
        <div className="absolute top-20 right-4 z-30">
          <TeammateCard handoff={handoff} compact={cardCompact} sessionId={sessionId} />
        </div>
      )}

      {/* Bottom strip, below the product: captions in the middle, mic and keyboard on the right */}
      <div
        className={cn(
          "pointer-events-none absolute bottom-0 left-0 z-30 flex h-16 flex-col items-center justify-center px-6",
          split ? "right-[21rem]" : "right-0",
        )}
      >
        {(errorText ?? (live ? null : speech.micError)) && (
          <p className="pointer-events-auto absolute bottom-full mb-2 rounded-full border border-warning/30 bg-canvas/95 px-3 py-1 text-xs text-warning shadow-panel backdrop-blur">
            {errorText ?? speech.micError}
          </p>
        )}
        <div className="pointer-events-auto relative flex w-full justify-center">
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
            showMic={!split}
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
              <svg
                viewBox="0 0 24 24"
                className="size-5 shrink-0 text-subtle"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                aria-hidden="true"
              >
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
              {error ??
                "Works best with public sites or a demo account. MetaMate stays on this site and never clicks pay or delete."}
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

      <p className="relative mt-8 text-xs text-subtle">
        Opens in full screen · Turn your sound on · Press Esc to leave full screen
      </p>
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
          MetaMate is putting together the report for this call
          {lines > 0 ? ` (${lines} moments captured)` : ""}.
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

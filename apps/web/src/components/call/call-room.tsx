"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { LogoMark } from "@/components/brand/logo";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useSpeech } from "@/hooks/use-speech";
import { cn } from "@/lib/cn";
import { createDemoAgent, getDemoTarget, nameFromUrl, normalizeUrl, type DemoTarget } from "@/lib/demo/agent";
import type { SignIn } from "@/lib/demo/live-agent";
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
import { AskInput, Participants, TranscriptFeed } from "./call-layout";
import { DemoProgress, initialPrep, PrepPanel, ProductCard, type PrepState } from "./demo-progress";
import { ExpandIcon, PeopleIcon, PhoneDownIcon, SpeakerIcon } from "./icons";
import { chapters, ProductStage } from "./product-stage";
import { loadProspect, rememberProspect, type Prospect } from "@/lib/demo/prospect";
import { badTags, goodTags, saveFeedback, saveReport, type CallReport } from "@/lib/demo/report";
import { takeSignIn } from "@/lib/demo/sign-in-handoff";
import { recordDemo, recordFeedback, recordLine, type LineKind } from "@/lib/demo/record";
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
// A person's speech fragments this close together read as one line in the transcript.
const MERGE_LINE_MS = 15_000;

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
  // Whether the prospect was talking to MetaMate before a colleague joined, so their mic goes back after.
  const micBeforeExpert = useRef(false);
  // Lines transcribed from speech (not typed): only these get glued together when a person pauses mid-sentence.
  const spokenLines = useRef(new Set<number>());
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
  // Set while a teammate shares their own screen (it replaces MetaMate's browser on the stage)
  const [screenBy, setScreenBy] = useState<string | null>(null);
  const screenByRef = useRef<string | null>(null);
  // Who asked for the demo (from the "Start a demo" popup), for the start screen, the brief and the report
  const [prospect, setProspect] = useState<Prospect | null>(null);
  const prospectRef = useRef<Prospect | null>(null);
  useEffect(() => {
    const p = loadProspect(sessionId);
    prospectRef.current = p;
    setProspect(p);
  }, [sessionId]);
  // Latest call facts for the expert's brief (read inside the event handler)
  const briefFacts = useRef({ shown: [] as string[], startedAt: 0, product: "StockPilot" });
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
  // Lines go in speaking order: a spoken line arrives only after its speaker finishes, so it can belong
  // above lines that came in while they were still talking.
  const addLine = useCallback(
    (
      speaker: Speaker,
      name: string,
      text: string,
      spokenAt?: number,
      // Extra detail saved with the line (handoff, someone joining, call ended)
      extra?: { kind?: LineKind; meta?: Record<string, unknown> },
    ) => {
      const id = ++lineId.current;
      const at = spokenAt ?? Date.now();
      if (spokenAt !== undefined) spokenLines.current.add(id);
      recordLine(sessionId, { speaker, name, text, at, ...extra });
      setLines((prev) => {
        const i = prev.findLastIndex((l) => l.at <= at);
        const before = prev[i];
        // Speech recognition ends a turn at short pauses: glue a person's fragments back into one line.
        if (
          before &&
          spokenAt !== undefined &&
          spokenLines.current.has(before.id) &&
          before.speaker === speaker &&
          before.name === name &&
          at - before.at < MERGE_LINE_MS
        ) {
          return prev.map((l) => (l === before ? { ...l, text: `${l.text} ${text}` } : l));
        }
        return [...prev.slice(0, i + 1), { id, speaker, name, text, at }, ...prev.slice(i + 1)];
      });
    },
    [sessionId],
  );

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
          setScreenBy(e.by ?? null);
          // Note it in the activity feed when a specialist starts or stops presenting.
          if ((e.by ?? null) !== screenByRef.current) {
            if (e.by) addLine("system", "", `${e.by} is sharing their screen. MetaMate is listening quietly.`);
            else if (screenByRef.current)
              addLine("system", "", `${screenByRef.current} stopped sharing. Back to MetaMate's walkthrough.`);
            screenByRef.current = e.by ?? null;
          }
          if (e.stream) setReady(true);
          break;
        case "prospect.hearing":
          setHearing(e.text);
          break;
        case "prospect.said":
          setHearing("");
          addLine("prospect", "You", e.text, e.at);
          showCaption("prospect", "You", e.text);
          break;
        case "handoff.requested":
          // Only a "human.joined" event (confirmed from LiveKit by the agent) may say someone joined.
          setHandoff((h) =>
            h?.status === "joined" ? h : { status: "requested", department: e.department, reason: e.reason, question: e.question },
          );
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
              prospectName: prospectRef.current?.name || undefined,
              company: prospectRef.current?.company || undefined,
              seen: briefFacts.current.shown,
              product: briefFacts.current.product,
              callStartedAt: briefFacts.current.startedAt || undefined,
            }),
          }).catch(() => {});
          addLine("system", "", `Bringing in ${e.department}${e.briefing ? `: ${e.briefing}` : ""}`, undefined, {
            kind: "handoff",
            meta: { department: e.department, reason: e.reason, question: e.question },
          });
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
          if (e.status === "passed" && e.capabilityName && e.stepType === "EXPLAIN_CAPABILITY") {
            const name = e.capabilityName;
            setShown((v) => (v.includes(name) ? v : [...v, name]));
          }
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
        case "handoff.invite":
          // Progress of the team invite only: it never says anyone joined.
          setHandoff((h) => (h && h.status === "requested" ? { ...h, invite: e.invite } : h));
          if (e.invite.status === "sent") addLine("system", "", `Invite ${e.invite.via === "calendar" ? "sent by calendar" : "emailed"} to ${e.invite.recipients ?? 0} colleague${e.invite.recipients === 1 ? "" : "s"}`);
          if (e.invite.status === "failed" || e.invite.status === "skipped") addLine("system", "", `Invite not sent: ${e.invite.reason ?? "unknown reason"}`);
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
            setMicOn((on) => {
              micBeforeExpert.current ||= on;
              return false;
            });
            void a?.setMic?.(false);
            a?.setCallMic?.(true)
              .then(() => setCallMicOn(true))
              .catch((err: Error) => showError(`Couldn't share your mic: ${err.message}`));
          }
          setJoinedAt(Date.now());
          addLine("system", "", `${e.name} (${e.role}) joined`, undefined, {
            kind: "human_joined",
            meta: { name: e.name, role: e.role },
          });
          break;
        case "human.video":
          setExpertVideo(e.stream);
          break;
        case "human.speaking":
          setExpertSpeaking(e.speaking);
          break;
        case "human.left":
          // Phase 7: the expert handed back or left; MetaMate has the floor again.
          setHandoff(null);
          addLine("system", "", e.why === "left" ? `${e.name} left the call` : `${e.name} handed the call back to MetaMate`);
          setExpertVideo(null);
          setExpertSpeaking(false);
          setJoinedAt(null);
          setCallMicOn(false);
          void agentRef.current?.setCallMic?.(false).catch(() => {});
          // Back to a two-way call with MetaMate: it needs the mic again, or it can only answer typed messages.
          if (isLive && micBeforeExpert.current) {
            micBeforeExpert.current = false;
            setMicOn(true);
            void agentRef.current?.setMic?.(true);
          }
          break;
        case "human.message":
          addLine("human", e.name, e.text, e.at);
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
    briefFacts.current = { shown, startedAt, product: product?.name ?? target?.name ?? "StockPilot" };
  }, [shown, startedAt, target, product]);

  // When the call ends, save what happened so "View report" can show it.
  useEffect(() => {
    if (!ended || reportSaved.current || !startedAt) return;
    reportSaved.current = true;
    recordLine(sessionId, { speaker: "system", kind: "session_ended", text: "Call ended", meta: { shown } });
    saveReport({
      sessionId,
      product: target?.name ?? "StockPilot",
      url: live ? target?.url : undefined,
      startedAt,
      endedAt: Date.now(),
      lines,
      shown,
      handoff: handoffLog.current,
      prospect: prospect ?? undefined,
    });
  }, [ended, sessionId, target, live, startedAt, lines, shown, prospect]);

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
    // MetaMate also goes quiet while a specialist presents their own screen, so it doesn't talk over them.
    agentRef.current?.setMuted?.(!voiceOn || screenBy !== null);
    if (!voiceOn) stopSpeaking();
  }, [voiceOn, screenBy, stopSpeaking]);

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

  function start(withMic: boolean, chosenUrl?: string, signIn?: SignIn) {
    // Must run inside the click: browsers only allow full screen and sound after a user gesture.
    void document.documentElement.requestFullscreen?.().catch(() => {});
    const chosen = chosenUrl ? { url: chosenUrl, name: nameFromUrl(chosenUrl) } : undefined;
    if (chosen) setTarget((t) => (t ? { ...t, ...chosen } : t));
    // The demo account goes straight to the agent in memory: never into state, the URL or storage.
    const agent = createDemoAgent(sessionId, chosen, signIn);
    const demo = { ...getDemoTarget(), ...chosen };
    const p = prospectRef.current;
    recordDemo(sessionId, {
      name: p?.name,
      email: p?.email,
      company: p?.company,
      productUrl: demo.url || p?.url,
      productName: demo.name,
    });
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
      // Live: published to the call. If the call isn't connected (or mock), it's just a local preview.
      const published = agent?.setCamera ? await agent.setCamera(next).catch(() => undefined) : undefined;
      if (published !== undefined) {
        if (!next) stopLocalCam();
        setSelfVideo(published);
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

  if (!started) return <StartGate sessionId={sessionId} onStart={start} micSupported={true} target={target} prospect={prospect} />;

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

  const split = handoff?.status === "joined";
  // With an expert on a live call, "Mute" is about the call; otherwise it's the mic MetaMate listens to.
  const micShownOn = split && live ? callMicOn : listening;
  const toggleMainMic = split && live ? toggleCallMic : toggleMic;
  const inviteExpert = () => send("I'd like to talk to an expert from your team.");

  return (
    <div className="bg-aurora flex h-dvh flex-col overflow-hidden">
      {/* Header */}
      <header className="flex h-16 shrink-0 items-center gap-4 border-b border-line/70 bg-canvas/70 px-5 backdrop-blur">
        <LogoMark className="size-8" />
        <span className="hidden text-lg font-semibold sm:block">
          Meta<span className="text-gradient">Mate</span>
        </span>
        <span className="hidden rounded-lg border border-line bg-canvas px-2.5 py-1 text-sm font-medium md:block">
          {productName} demo · {ended ? "Ended" : "Active"}
        </span>
        <div className="mx-auto flex items-center gap-2 text-sm text-muted">
          {!ended && <span className="size-2 animate-pulse rounded-full bg-danger" />}
          <span className="font-medium text-fg">{ended ? "Call ended" : "Live call"}</span>·
          <span className="font-mono">{formatDuration(now - startedAt)}</span>
          <span className="hidden lg:inline">· {statusText}</span>
        </div>
        <div className="flex items-center gap-1 rounded-full border border-line bg-canvas p-1">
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
          className="h-10"
          disabled={ended || handoff !== null}
          onClick={inviteExpert}
          title="Bring a real person from the team into this call, now"
        >
          <PeopleIcon className="size-[18px]" />
          {split ? `${handoff?.name} is here` : handoff ? "Expert requested" : "Invite teammate"}
        </Button>
        <Button variant="danger" className="h-10" onClick={endCall} disabled={ended}>
          <PhoneDownIcon className="size-[18px]" />
          End demo
        </Button>
      </header>

      <main className="grid min-h-0 flex-1 gap-5 p-5 lg:grid-cols-[minmax(0,1fr)_25rem]">
        {/* MetaMate's shared screen */}
        <section className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-line bg-canvas/80 shadow-panel backdrop-blur">
          <div className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-line px-5">
            <div className="flex min-w-0 items-center gap-2.5">
              <MonitorIcon />
              <span className="truncate font-semibold">
                {screenBy
                  ? `${screenBy}'s screen · Shared by your specialist`
                  : "MetaMate shared screen · Live product walkthrough"}
              </span>
            </div>
            <span className="flex shrink-0 items-center gap-2 rounded-lg border border-brand/25 bg-brand-soft px-2.5 py-1 text-xs">
              <span className={cn("size-2 rounded-full", ended ? "bg-subtle" : "animate-pulse bg-success")} />
              <span className="font-semibold tracking-wide text-brand-light uppercase">Live</span>
              <span className="max-w-48 truncate text-muted">
                {screenBy ? `${screenBy} presenting` : (actionLabel ?? "MetaMate navigating")}
              </span>
            </span>
          </div>

          <div className="bg-grid relative min-h-0 flex-1">
            <ProductStage
              page={page}
              actionLabel={actionLabel}
              ready={ready}
              spotlight={spotlight}
              frame={live ? frame : undefined}
              video={live ? video : undefined}
            />
            {/* Graph mode: preparing the product, then what it is and how the planned demo goes */}
            {prep && (
              <div className="absolute inset-0 z-20 flex items-center justify-center p-6">
                <PrepPanel prep={prep} productName={productName} onRetry={retry} />
              </div>
            )}
            {(product || demo) && (
              <div className={cn("absolute left-3 z-10 hidden max-w-sm flex-col gap-2 md:flex", demo ? "bottom-3" : "top-3")}>
                {product && !demo && <ProductCard product={product} />}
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
            {(errorText ?? (live ? null : speech.micError)) && (
              <p className="absolute bottom-3 left-1/2 z-20 -translate-x-1/2 rounded-full border border-warning/30 bg-canvas/95 px-3 py-1 text-xs text-warning shadow-panel">
                {errorText ?? speech.micError}
              </p>
            )}
          </div>
        </section>

        {/* Participants, handoff, transcript and the ask box */}
        <aside className="flex min-h-0 flex-col gap-4 overflow-hidden rounded-2xl border border-line bg-canvas/85 p-5 shadow-panel backdrop-blur">
          <Participants
            agentStatus={statusText}
            agentSpeaking={status === "speaking"}
            selfVideo={camOn ? selfVideo : null}
            micOn={micShownOn}
            handoff={handoff}
            expertVideo={expertVideo}
            expertSpeaking={expertSpeaking}
            expertPresenting={screenBy !== null}
            camOn={camOn}
            onToggleMic={toggleMainMic}
            onToggleCamera={() => void toggleCamera()}
            controlsDisabled={ended}
          />

          {handoff && !split && <TeammateCard handoff={handoff} compact={false} sessionId={sessionId} />}

          <div className="flex min-h-0 flex-1 flex-col border-t border-line pt-4">
            <h2 className="text-base font-semibold">Live transcript &amp; activity</h2>
            <div className="mt-3 min-h-0 flex-1 overflow-y-auto pr-1">
              <TranscriptFeed lines={lines} startedAt={startedAt} interim={interim} expertName={handoff?.name} />
            </div>
          </div>

          <AskInput
            onSend={send}
            disabled={ended}
            placeholder={split ? "Ask MetaMate (your teammate hears you on the call)…" : "Ask MetaMate anything…"}
          />
        </aside>
      </main>

      {ended && <EndedOverlay sessionId={sessionId} lines={lines.length} product={productName} />}
    </div>
  );
}

function MonitorIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-5 shrink-0 text-muted"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </svg>
  );
}

/**
 * First screen. With the real agent, the prospect can paste any product's URL; MetaMate explores it and
 * gives a guided walkthrough. One click starts it in full screen (browsers need a click for full screen and sound).
 */
function StartGate({
  sessionId,
  onStart,
  micSupported,
  target,
  prospect,
}: {
  sessionId: string;
  onStart: (withMic: boolean, url?: string, signIn?: SignIn) => void;
  micSupported: boolean;
  target: DemoTarget | null;
  prospect: Prospect | null;
}) {
  const [withMic, setWithMic] = useState(true);
  // Came from the "Start a demo" popup: the product is already chosen, so skip the website field.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(new URLSearchParams(window.location.search).get("ready") === "1"), []);
  const [urlInput, setUrlInput] = useState<string | null>(null); // null = untouched, use the default
  const [error, setError] = useState<string | null>(null);
  // A demo account for products behind a login. Kept in this component's memory only.
  const [needsLogin, setNeedsLogin] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  // Entered in the "Start a demo" popup: shown as one line instead of asking again.
  const [fromPopup, setFromPopup] = useState(false);
  useEffect(() => {
    const account = takeSignIn(sessionId);
    if (!account) return;
    setNeedsLogin(true);
    setUsername(account.username);
    setPassword(account.password);
    setFromPopup(true);
  }, [sessionId]);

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
    const signIn = needsLogin ? { username: username.trim(), password } : undefined;
    if (signIn && (!signIn.username || !signIn.password)) {
      setError("Enter the demo account's username and password, or turn off the login option.");
      return;
    }
    onStart(withMic && micSupported, parsed, signIn);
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
        {prospect?.name ? `${prospect.name.split(" ")[0]}, your live demo of ` : "Your live demo of "}
        <span className="text-gradient">{productName}</span>
        {ready ? " is ready" : ""}
      </h1>
      <p className="relative mt-4 max-w-xl text-lg text-pretty text-muted">
        {ready
          ? "MetaMate will walk you through it in plain business terms. Ask anything as you go, and bring in a person from the team whenever you want."
          : live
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
        {live && !ready && (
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

        {/* The login option is shown on every start screen, including one opened with the product already chosen. */}
        {live && (
          <div className="w-full text-left">
            {ready && error && <p className="mb-2 text-xs text-danger">{error}</p>}
            {fromPopup ? (
              <p className="mt-3 text-center text-sm text-muted">
                MetaMate will sign in as <span className="font-medium text-fg">{username}</span>
                {" · "}
                <button
                  type="button"
                  onClick={() => setFromPopup(false)}
                  className="cursor-pointer font-medium text-brand-light hover:underline"
                >
                  Change
                </button>
              </p>
            ) : (
            <>
            <label className="mt-3 flex cursor-pointer items-center gap-2 text-sm text-muted">
              <input
                type="checkbox"
                checked={needsLogin}
                onChange={(e) => {
                  setNeedsLogin(e.target.checked);
                  setError(null);
                }}
                className="size-4 accent-[var(--color-brand)]"
              />
              This product needs a login
            </label>

            {needsLogin && (
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="demo-username" className="mb-1.5 block text-sm font-medium text-fg">
                    Demo username / email
                  </label>
                  <input
                    id="demo-username"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    required
                    maxLength={200}
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      setError(null);
                    }}
                    className="h-11 w-full rounded-2xl border border-line-strong bg-canvas/90 px-4 text-base text-fg shadow-panel backdrop-blur transition placeholder:text-subtle focus:border-brand focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="demo-password" className="mb-1.5 block text-sm font-medium text-fg">
                    Demo password
                  </label>
                  <input
                    id="demo-password"
                    type="password"
                    autoComplete="new-password"
                    required
                    maxLength={200}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setError(null);
                    }}
                    className="h-11 w-full rounded-2xl border border-line-strong bg-canvas/90 px-4 text-base text-fg shadow-panel backdrop-blur transition placeholder:text-subtle focus:border-brand focus:outline-none"
                  />
                </div>
                <p className="text-xs text-subtle sm:col-span-2">
                  Use a demo account with sample data only. It&apos;s used only for this session and never stored.
                </p>
              </div>
            )}
            </>
            )}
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

        <a
          href="/demo/schedule"
          onClick={() => prospect && rememberProspect({ ...prospect, url: target?.url ?? prospect.url })}
          className="text-sm font-medium text-brand-light hover:underline"
        >
          Not now? Schedule for later →
        </a>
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

/** After the call: a quick rating for the prospect, then the way to the report. The answers land in the report. */
function EndedOverlay({ sessionId, lines, product }: { sessionId: string; lines: number; product: string }) {
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [tags, setTags] = useState<string[]>([]);
  const [comment, setComment] = useState("");
  const [done, setDone] = useState<"sent" | "skipped" | null>(null);
  const shown = hover || rating;
  const options =
    rating === 0
      ? []
      : rating >= 4
        ? goodTags
        : rating <= 2
          ? badTags
          : [...goodTags.slice(0, 2), ...badTags.slice(0, 2)];
  const words = ["", "Poor", "Not great", "Okay", "Good", "Excellent"];

  function send() {
    const feedback = { rating, tags: tags.filter((t) => options.includes(t)), comment: comment.trim(), at: Date.now() };
    saveFeedback(sessionId, feedback); // for the prospect's own report page
    recordFeedback(sessionId, feedback); // for the admin dashboard
    setDone("sent");
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-[rgb(40_44_70/0.28)] p-6 backdrop-blur-md">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="mm-feedback-title"
        className="mm-dialog w-full max-w-md rounded-[32px] border border-transparent bg-[linear-gradient(rgb(255_255_255/0.6),rgb(255_255_255/0.6))_padding-box,linear-gradient(135deg,rgb(var(--mm-c1-rgb)/0.45),rgb(255_255_255/0.7)_45%,rgb(var(--mm-c3-rgb)/0.45))_border-box] p-2 shadow-[0_40px_90px_-30px_rgb(20_20_60/0.45)]"
        style={{ animation: "mm-dialog-in 0.35s cubic-bezier(0.22, 1, 0.36, 1)" }}
      >
        <div className="rounded-[26px] bg-canvas px-7 pt-8 pb-7 text-center">
          {done ? (
            <>
              <span className="bg-brand-gradient mx-auto flex size-14 items-center justify-center rounded-full text-white shadow-glow">
                <svg
                  viewBox="0 0 24 24"
                  className="size-7"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M5 12.5l4.5 4.5L19 7.5" />
                </svg>
              </span>
              <h2 id="mm-feedback-title" className="font-display mt-5 text-2xl font-semibold">
                {done === "sent" ? "Thanks for the feedback" : "Thanks for joining"}
              </h2>
              <p className="mt-2 text-muted">
                MetaMate is putting together the report for this call{lines > 0 ? ` (${lines} moments captured)` : ""}.
              </p>
              <div className="mt-7 flex flex-col gap-2">
                <ButtonLink href={`/analytics/${sessionId}`} className="h-12">
                  View report
                </ButtonLink>
                <ButtonLink href="/" variant="ghost">
                  Back to home
                </ButtonLink>
              </div>
            </>
          ) : (
            <>
              <h2 id="mm-feedback-title" className="font-display text-2xl font-semibold">
                How was your {product} demo?
              </h2>
              <p className="mt-2 text-muted">Your answer goes straight to the team that ran it.</p>

              <div className="mt-6 flex justify-center gap-1.5" onMouseLeave={() => setHover(0)}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setRating(n)}
                    onMouseEnter={() => setHover(n)}
                    aria-label={`${n} out of 5: ${words[n]}`}
                    aria-pressed={rating === n}
                    className="cursor-pointer rounded-full p-1 transition hover:scale-110 focus-visible:outline-2 focus-visible:outline-brand"
                  >
                    <svg viewBox="0 0 24 24" className="size-10" aria-hidden="true">
                      <defs>
                        <linearGradient id={`mm-star-${n}`} x1="0" y1="0" x2="1" y2="1">
                          <stop offset="0" style={{ stopColor: "var(--mm-c1)" }} />
                          <stop offset="0.5" style={{ stopColor: "var(--mm-c2)" }} />
                          <stop offset="1" style={{ stopColor: "var(--mm-c3)" }} />
                        </linearGradient>
                      </defs>
                      <path
                        d="M12 3.2l2.6 5.5 6 .8-4.4 4.1 1.1 5.9L12 16.6l-5.3 2.9 1.1-5.9-4.4-4.1 6-.8z"
                        fill={n <= shown ? `url(#mm-star-${n})` : "none"}
                        stroke={n <= shown ? "none" : "#c5cbe0"}
                        strokeWidth="1.5"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>
                ))}
              </div>
              <p className="mt-1 h-5 text-sm font-medium text-brand-light">{words[shown]}</p>

              {options.length > 0 && (
                <>
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    {options.map((t) => {
                      const on = tags.includes(t);
                      return (
                        <button
                          key={t}
                          type="button"
                          aria-pressed={on}
                          onClick={() => setTags((x) => (on ? x.filter((y) => y !== t) : [...x, t]))}
                          className={cn(
                            "cursor-pointer rounded-full border px-3.5 py-1.5 text-sm transition",
                            on
                              ? "border-purple/50 bg-purple/10 font-medium text-[#7c3aed]"
                              : "border-line bg-canvas text-muted hover:border-purple/40 hover:text-fg",
                          )}
                        >
                          {t}
                        </button>
                      );
                    })}
                  </div>
                  <textarea
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    maxLength={300}
                    rows={2}
                    placeholder="Anything else? (optional)"
                    className="mt-4 w-full resize-none rounded-xl border border-line-strong bg-canvas px-4 py-3 text-left text-fg placeholder:text-subtle focus:border-brand focus:ring-4 focus:ring-brand/10 focus:outline-none"
                  />
                </>
              )}

              <button
                type="button"
                onClick={send}
                disabled={rating === 0}
                className="mt-6 flex h-12 w-full cursor-pointer items-center justify-center rounded-xl bg-[linear-gradient(90deg,var(--mm-c1),var(--mm-c2)_55%,var(--mm-c3))] font-semibold text-white shadow-[0_12px_28px_-10px_rgb(var(--mm-c2-rgb)/0.7)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Send feedback
              </button>
              <button
                type="button"
                onClick={() => setDone("skipped")}
                className="mt-3 cursor-pointer text-sm text-muted hover:text-fg"
              >
                Skip
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function formatDuration(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(total / 60)).padStart(2, "0");
  const s = String(total % 60).padStart(2, "0");
  return `${m}:${s}`;
}

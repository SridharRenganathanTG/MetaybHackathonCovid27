"use client";

import { useEffect, useRef, useState } from "react";
import { LogoMark } from "@/components/brand/logo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getMockBrief, type HandoffBrief } from "@/lib/demo/brief";
import { departmentLabel } from "@/lib/demo/types";
import { ExpertCall } from "./expert-call";

type Stage = "brief" | "joining" | "joined" | "left";

export function JoinScreen({ sessionId }: { sessionId: string }) {
  const [brief, setBrief] = useState<HandoffBrief | null>(null);
  const [stage, setStage] = useState<Stage>("brief");
  const [now, setNow] = useState<number | null>(null);
  const [name, setName] = useState("");
  // Mic and camera choices from the preview, carried into the call
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);

  // The real brief, saved when MetaMate asked for a person. Until there is one, show the sample and keep checking.
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      const res = await fetch(`/api/briefs/${encodeURIComponent(sessionId)}`).catch(() => null);
      const real = res?.ok ? ((await res.json()) as HandoffBrief) : null;
      if (stop) return;
      setBrief((b) => real ?? b ?? getMockBrief(sessionId));
      if (real) setName((n) => n || real.member.name);
      else timer = setTimeout(load, 3000);
    };
    void load();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [sessionId]);

  useEffect(() => {
    const first = setTimeout(() => setNow(Date.now()), 0);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, []);

  // Joins the same LiveKit room as the prospect and MetaMate (see ExpertCall).
  function join() {
    setStage("joined");
  }

  if (!brief || now === null) {
    return (
      <div className="flex h-dvh items-center justify-center gap-3 text-muted">
        <span className="size-5 animate-spin rounded-full border-2 border-human/30 border-t-human" />
        Loading the brief…
      </div>
    );
  }

  const live = formatDuration(now - brief.callStartedAt);
  const dept = departmentLabel[brief.member.department];

  if (stage === "joined") {
    return (
      <ExpertCall
        sessionId={sessionId}
        name={name.trim() || brief.member.name}
        prospectName={brief.real ? "Prospect" : brief.prospect.name}
        onLeave={() => setStage("left")}
        startMic={micOn}
        startCam={camOn}
      />
    );
  }

  if (stage === "left") {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center px-6 text-center">
        <LogoMark className="size-12" />
        <h1 className="mt-5 text-3xl font-semibold">You left the call</h1>
        <p className="mt-2 max-w-md text-muted">
          Thanks for stepping in. Your part of the conversation goes into the call report.
        </p>
      </div>
    );
  }

  const who =
    brief.real && brief.prospect.name === "the prospect"
      ? "a prospect"
      : `${brief.prospect.name}${brief.prospect.company ? ` from ${brief.prospect.company}` : ""}`;
  const firstName = (name.trim() || brief.member.name).split(" ")[0];

  return (
    <div className="flex min-h-dvh flex-col">
      <TopBar live={live} dept={dept} product={brief.product} name={name.trim() || brief.member.name} />

      <main className="mx-auto grid w-full max-w-6xl flex-1 items-start gap-8 px-6 py-8 lg:grid-cols-[minmax(0,1fr)_23rem] lg:items-center lg:gap-10 lg:py-6">
        {/* The brief */}
        <section>
          {!brief.real && (
            <p className="mb-4 rounded-xl border border-warning/30 bg-canvas/80 px-4 py-2 text-sm text-warning">
              MetaMate hasn&apos;t asked for anyone on this call yet, so this is a sample brief. It updates by itself.
            </p>
          )}
          <h1 className="max-w-[20ch] text-4xl leading-[1.05] font-semibold text-balance sm:text-[2.75rem]">
            {firstName}, a prospect needs you on a live demo
          </h1>
          <p className="mt-3 max-w-[60ch] text-base leading-7 text-muted sm:text-lg">
            MetaMate is showing {brief.product ?? "the product"} to {who}. It answered what it could; this one needs a
            person.
          </p>

          <div className="relative mt-5 overflow-hidden rounded-[24px] border border-human/30 bg-[linear-gradient(150deg,rgb(124_58_237/0.1),#fff_60%)] px-6 py-5 shadow-panel">
            <div className="text-sm font-medium text-human">Their question</div>
            <p className="font-display mt-1.5 text-xl leading-snug font-semibold text-fg sm:text-2xl">
              &ldquo;{brief.question}&rdquo;
            </p>
          </div>

          <NotesCard brief={brief} />
        </section>

        {/* Joining */}
        <aside className="lg:sticky lg:top-24">
          <div className="rounded-[28px] border border-line bg-canvas/90 p-5 shadow-panel backdrop-blur">
            <Preview name={firstName} micOn={micOn} camOn={camOn} onMic={setMicOn} onCam={setCamOn} />

            <label className="mt-4 block">
              <span className="text-sm font-medium">Join as</span>
              <span className="relative mt-1.5 block">
                <input
                  value={name || brief.member.name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={30}
                  className="h-11 w-full rounded-xl border border-line-strong bg-canvas pr-11 pl-4 text-base text-fg focus:border-brand focus:outline-none"
                />
                {(name || brief.member.name).trim() && (
                  <svg
                    viewBox="0 0 24 24"
                    className="absolute top-1/2 right-3.5 size-5 -translate-y-1/2 text-brand"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="9" />
                    <path d="M8.5 12.5l2.5 2.5 4.5-5" />
                  </svg>
                )}
              </span>
            </label>

            <button
              type="button"
              onClick={join}
              className="mt-3 flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[linear-gradient(90deg,var(--mm-c3),var(--mm-c2)_60%,var(--mm-c3))] text-base font-semibold text-white shadow-[0_10px_30px_-8px_rgb(var(--mm-c2-rgb)/0.6)] transition hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            >
              Join the call
              <svg
                viewBox="0 0 24 24"
                className="size-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M5 12h14M13 6l6 6-6 6" />
              </svg>
            </button>

            <ul className="mt-4 space-y-2 text-sm text-muted">
              {[
                "You'll see the product exactly as the prospect does",
                "MetaMate introduces you, then steps back",
                "Take over by voice, chat or screen share whenever you need",
              ].map((t) => (
                <li key={t} className="flex gap-3">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-subtle" />
                  {t}
                </li>
              ))}
            </ul>
          </div>
        </aside>
      </main>
    </div>
  );
}

/**
 * Mic and camera check before joining. The ring and bars follow the real mic level; the choices carry into the call.
 * Everything stops when they leave this screen.
 */
function Preview({
  name,
  micOn,
  camOn,
  onMic,
  onCam,
}: {
  name: string;
  micOn: boolean;
  camOn: boolean;
  onMic: (on: boolean) => void;
  onCam: (on: boolean) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [cam, setCam] = useState<MediaStream | null>(null);
  const [level, setLevel] = useState(0);
  const [note, setNote] = useState<string | null>(null);

  // Camera preview
  useEffect(() => {
    if (!camOn) return;
    let stream: MediaStream | null = null;
    let stopped = false;
    navigator.mediaDevices
      .getUserMedia({ video: { width: 640, height: 360 } })
      .then((s) => {
        if (stopped) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        setCam(s);
        setNote(null);
      })
      .catch(() => {
        setNote("Camera blocked. Allow it in the address bar, or join without it.");
        onCam(false);
      });
    return () => {
      stopped = true;
      stream?.getTracks().forEach((t) => t.stop());
      setCam(null);
    };
  }, [camOn, onCam]);

  useEffect(() => {
    if (video.current) video.current.srcObject = cam;
  }, [cam]);

  // Mic level, for the moving bars
  useEffect(() => {
    if (!micOn) return setLevel(0);
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let raf = 0;
    let stopped = false;
    navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((s) => {
        if (stopped) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        ctx.createMediaStreamSource(s).connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (const v of data) sum += (v - 128) ** 2;
          setLevel(Math.min(1, Math.sqrt(sum / data.length) / 30));
          raf = requestAnimationFrame(tick);
        };
        tick();
      })
      .catch(() => {
        setNote("Microphone blocked. Allow it in the address bar to be heard.");
        onMic(false);
      });
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      void ctx?.close();
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [micOn, onMic]);

  const bars = [0.45, 0.8, 0.6, 1, 0.7];

  return (
    <div>
      <div className="relative aspect-video overflow-hidden rounded-[20px] bg-[radial-gradient(80%_70%_at_50%_45%,#2a3156,#161a33)] text-white">
        {camOn && cam ? (
          <video ref={video} autoPlay playsInline muted className="h-full w-full -scale-x-100 object-cover" />
        ) : (
          <div className="flex h-full items-center justify-center gap-3">
            <Bars values={bars} level={level} />
            <span
              className="relative flex size-20 items-center justify-center rounded-full p-[3px] transition-transform duration-100"
              style={{
                background:
                  "conic-gradient(from 200deg, var(--mm-c1), var(--mm-c2), var(--mm-c3), var(--mm-c3), var(--mm-c1))",
                transform: `scale(${1 + level * 0.08})`,
                boxShadow: `0 0 ${20 + level * 40}px rgb(var(--mm-c2-rgb) / ${0.35 + level * 0.4})`,
              }}
            >
              <span className="flex size-full items-center justify-center rounded-full bg-[linear-gradient(140deg,var(--mm-c1),#7b5cf0_50%,var(--mm-c3))] text-2xl font-semibold">
                {name.slice(0, 2).toUpperCase()}
              </span>
            </span>
            <Bars values={[...bars].reverse()} level={level} />
          </div>
        )}

        {/* Controls */}
        <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-black/50 to-transparent p-3.5">
          <div className="flex gap-2">
            <PreviewButton
              on={micOn}
              onClick={() => onMic(!micOn)}
              label={micOn ? "Mute microphone" : "Unmute microphone"}
            >
              <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z" />
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
              {!micOn && <path d="M4 4l16 16" />}
            </PreviewButton>
            <PreviewButton
              on={camOn}
              onClick={() => onCam(!camOn)}
              label={camOn ? "Turn camera off" : "Turn camera on"}
            >
              <rect x="3" y="7" width="13" height="10" rx="2" />
              <path d="M16 11l5-3v8l-5-3" />
              {!camOn && <path d="M3 4l17 16" />}
            </PreviewButton>
          </div>
          <span className="rounded-full bg-black/55 px-3 py-1.5 text-xs font-medium whitespace-nowrap backdrop-blur sm:text-sm">
            {camOn ? "Camera is on" : "Camera is off"}
            {micOn ? "" : ", mic muted"}
          </span>
        </div>
      </div>
      {note && <p className="mt-2 text-xs text-warning">{note}</p>}
    </div>
  );
}

function Bars({ values, level }: { values: number[]; level: number }) {
  return (
    <span className="flex items-center gap-1" aria-hidden="true">
      {values.map((h, i) => (
        <span
          key={i}
          className="w-[3px] rounded-full bg-[linear-gradient(var(--mm-c1),var(--mm-c3))] transition-[height] duration-100"
          style={{ height: `${6 + h * (6 + level * 34)}px`, opacity: 0.5 + level * 0.5 }}
        />
      ))}
    </span>
  );
}

function PreviewButton({
  on,
  onClick,
  label,
  children,
}: {
  on: boolean;
  onClick: () => void;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={`flex size-10 cursor-pointer items-center justify-center rounded-full backdrop-blur transition ${
        on ? "bg-white/15 hover:bg-white/25" : "bg-danger hover:bg-danger/90"
      }`}
    >
      <svg
        viewBox="0 0 24 24"
        className="size-5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {children}
      </svg>
    </button>
  );
}

/** MetaMate's notes: the first line as the headline, the rest as points. */
function NotesCard({ brief }: { brief: HandoffBrief }) {
  const raw = (brief.notes ?? "").trim();
  const parts = raw
    ? raw.includes("\n") || /(^|\s)[•-]\s/.test(raw)
      ? raw.split(/\n|\s?[•]\s|(?:^|\n)-\s/).map((x) => x.replace(/^[-•]\s*/, "").trim())
      : raw.split(/(?<=[.!?])\s+(?=[A-Z])/)
    : [];
  const [head, ...points] = parts.filter(Boolean);

  return (
    <div className="mt-4 rounded-[24px] border border-transparent bg-[linear-gradient(#fff,#fff)_padding-box,linear-gradient(120deg,rgb(var(--mm-c1-rgb)/0.5),rgb(var(--mm-c3-rgb)/0.5),rgb(217_83_30/0.35))_border-box] px-6 py-5 shadow-panel">
      <div className="flex items-center gap-2 text-subtle">
        <svg
          viewBox="0 0 24 24"
          className="size-5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="4" y="8" width="16" height="12" rx="3" />
          <path d="M12 4v4M9 13h.01M15 13h.01M9.5 17h5M2 13v2M22 13v2" />
        </svg>
        MetaMate&apos;s notes
      </div>
      {head ? (
        <>
          <p className="mt-2 text-base leading-6 font-semibold text-fg sm:text-lg">{head}</p>
          {points.length > 0 && (
            <ul className="mt-2 space-y-1.5 text-[15px] leading-6 text-fg">
              {points.map((p) => (
                <li key={p} className="flex gap-3">
                  <span className="mt-2.5 size-1.5 shrink-0 rounded-full bg-fg" />
                  {p}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="mt-2 text-base leading-6 font-semibold text-fg sm:text-lg">{brief.reason}</p>
      )}
      {(brief.seen.length > 0 || head) && (
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-3 text-sm">
          {head && <span className="text-muted">{brief.reason}</span>}
          {brief.seen.length > 0 && (
            <span className="flex flex-wrap gap-1.5">
              {brief.seen.map((s) => (
                <Badge key={s} tone="brand">
                  ✓ {s}
                </Badge>
              ))}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function TopBar({ live, dept, product, name }: { live: string; dept: string; product?: string; name: string }) {
  return (
    <header className="border-b border-line/70 bg-canvas/70 backdrop-blur">
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-4 px-6">
        <div className="flex items-center gap-2.5">
          <LogoMark className="size-8" />
          <span className="text-lg font-semibold">
            Meta<span className="text-gradient">Mate</span>
          </span>
        </div>
        <div className="hidden items-center gap-2.5 text-sm text-muted md:flex">
          <span className="relative flex size-2.5">
            <span className="absolute inset-0 animate-ping rounded-full bg-danger/60" />
            <span className="relative size-2.5 rounded-full bg-danger" />
          </span>
          {product ? `${product} demo in progress` : "Demo in progress"}
          <span className="font-mono text-fg">{live}</span>
        </div>
        <div className="flex items-center gap-4">
          <Badge tone="human" dot pulse>
            {dept} needed now
          </Badge>
          <span className="hidden items-center gap-2 sm:flex">
            <span className="relative flex size-8 items-center justify-center rounded-full bg-human text-xs font-semibold text-white">
              {name.slice(0, 2).toUpperCase()}
              <span className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full bg-success ring-2 ring-canvas" />
            </span>
            <span className="text-sm font-medium">{name}</span>
          </span>
        </div>
      </div>
    </header>
  );
}

function formatDuration(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

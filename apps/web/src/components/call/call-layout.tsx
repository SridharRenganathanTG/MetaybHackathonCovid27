"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { LogoMark } from "@/components/brand/logo";
import { cn } from "@/lib/cn";
import { departmentLabel, type Handoff, type TranscriptLine } from "@/lib/demo/types";
import { CameraIcon, MicIcon, SendIcon } from "./icons";

/** "Call participants": MetaMate, you, and the expert once MetaMate brings one in. */
export function Participants({
  agentStatus,
  agentSpeaking,
  selfVideo,
  micOn,
  handoff,
  expertVideo,
  expertSpeaking,
  expertPresenting,
  camOn,
  onToggleMic,
  onToggleCamera,
  controlsDisabled,
}: {
  camOn: boolean;
  onToggleMic: () => void;
  onToggleCamera: () => void;
  controlsDisabled?: boolean;
  agentStatus: string;
  agentSpeaking: boolean;
  selfVideo: MediaStream | null;
  micOn: boolean;
  handoff: Handoff | null;
  expertVideo: MediaStream | null;
  expertSpeaking: boolean;
  /** The expert is sharing their own screen */
  expertPresenting?: boolean;
}) {
  const count = handoff?.status === "joined" ? 3 : 2;
  return (
    <section>
      <h2 className="text-base font-semibold">Call participants ({count})</h2>
      <div className={cn("mt-3 grid gap-2.5", handoff ? "grid-cols-3" : "grid-cols-2")}>
        <Person
          name="MetaMate AI"
          role={`AI demo agent · ${agentStatus}`}
          active={agentSpeaking}
          tone="brand"
          avatar={
            <span className="relative flex size-14 items-center justify-center rounded-full bg-canvas shadow-[0_0_0_3px_var(--mm-c1),0_0_0_6px_rgb(var(--mm-c3-rgb)/0.35)]">
              <LogoMark className="size-8" />
            </span>
          }
          wave={agentSpeaking}
        />
        <Person
          name="You"
          role={micOn ? "Prospect" : "Prospect · muted"}
          tone="neutral"
          video={selfVideo}
          mirrored
          avatar={<Initials text="YOU" className="bg-surface-3 text-muted" />}
          badge={<span className="size-2 rounded-full bg-success" />}
          actions={
            <>
              <TileButton
                on={micOn}
                onClick={onToggleMic}
                disabled={controlsDisabled}
                title={micOn ? "Mute" : "Unmute"}
              >
                <MicIcon off={!micOn} className="size-4" />
              </TileButton>
              <TileButton
                on={camOn}
                onClick={onToggleCamera}
                disabled={controlsDisabled}
                title={camOn ? "Stop video" : "Start video"}
              >
                <CameraIcon off={!camOn} className="size-4" />
              </TileButton>
            </>
          }
        />
        {handoff && (
          <Person
            name={handoff.status === "joined" ? (handoff.name ?? "Teammate") : handoff.invite?.status === "sent" ? "Invited" : handoff.invite && handoff.invite.status !== "sending" ? "Invite not sent" : "Inviting…"}
            role={`${handoff.role ?? departmentLabel[handoff.department]}${handoff.status === "joined" ? (expertPresenting ? " · Presenting" : expertSpeaking ? " · Speaking" : " · In call") : handoff.invite?.status === "sent" ? " · Waiting to join" : ""}`}
            active={expertSpeaking}
            tone="human"
            video={handoff.status === "joined" ? expertVideo : null}
            avatar={
              handoff.status === "joined" ? (
                <Initials text={(handoff.name ?? "?").slice(0, 2).toUpperCase()} className="bg-human text-white" />
              ) : (
                <span className="size-12 animate-spin rounded-full border-2 border-human/25 border-t-human" />
              )
            }
          />
        )}
      </div>
    </section>
  );
}

function Person({
  name,
  role,
  avatar,
  video,
  mirrored,
  active,
  wave,
  tone,
  badge,
  actions,
}: {
  actions?: ReactNode;
  name: string;
  role: string;
  avatar: ReactNode;
  video?: MediaStream | null;
  mirrored?: boolean;
  active?: boolean;
  wave?: boolean;
  tone: "brand" | "human" | "neutral";
  badge?: ReactNode;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = video ?? null;
  }, [video]);

  return (
    <div
      className={cn(
        "relative flex flex-col items-center overflow-hidden rounded-2xl border bg-canvas px-2 pt-4 pb-3 text-center transition",
        active &&
          tone === "brand" &&
          "border-transparent bg-[linear-gradient(#fff,#fff)_padding-box,linear-gradient(135deg,var(--mm-c1),var(--mm-c3))_border-box] shadow-glow",
        active && tone === "human" && "border-human ring-2 ring-human/30",
        !active && "border-line",
      )}
    >
      {/* Camera on: the video fills the whole card; name and buttons sit on top of it */}
      {video && (
        <>
          <video
            ref={ref}
            autoPlay
            playsInline
            muted
            className={cn("absolute inset-0 h-full w-full object-cover", mirrored && "-scale-x-100")}
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/10 to-transparent" />
        </>
      )}
      <div className={cn("relative flex h-16 items-center justify-center", video && "invisible")}>
        {wave && <Wave side="left" />}
        {avatar}
        {wave && <Wave side="right" />}
      </div>
      {badge && <span className="absolute top-2.5 right-2.5 z-10">{badge}</span>}
      <div className={cn("relative mt-2 w-full truncate text-sm font-semibold", video && "text-white")}>{name}</div>
      <div className={cn("relative line-clamp-2 w-full text-[11px] leading-4", video ? "text-white/80" : "text-muted")}>
        {role}
      </div>
      {actions && <div className="relative mt-2 flex gap-2">{actions}</div>}
    </div>
  );
}

function TileButton({
  on,
  children,
  ...props
}: { on: boolean; children: ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "flex size-8 cursor-pointer items-center justify-center rounded-full border transition disabled:cursor-not-allowed disabled:opacity-40",
        on
          ? "border-line bg-canvas text-fg hover:bg-surface-2"
          : "border-danger bg-danger text-white hover:bg-danger/90",
      )}
    >
      {children}
    </button>
  );
}

function Initials({ text, className }: { text: string; className?: string }) {
  return (
    <span className={cn("flex size-14 items-center justify-center rounded-full text-sm font-semibold", className)}>
      {text}
    </span>
  );
}

function Wave({ side }: { side: "left" | "right" }) {
  return (
    <span
      className={cn(
        "absolute top-1/2 flex -translate-y-1/2 items-center gap-0.5",
        side === "left" ? "right-full mr-1" : "left-full ml-1",
      )}
    >
      {[0.5, 0.9, 0.6, 1].map((h, i) => (
        <span
          key={i}
          className="w-0.5 origin-center animate-[mm-wave_0.9s_ease-in-out_infinite] rounded-full bg-brand"
          style={{ height: `${h * 18}px`, animationDelay: `${(side === "left" ? 3 - i : i) * 0.12}s` }}
        />
      ))}
    </span>
  );
}

/** "Live transcript & activity": everyone's words, plus handoff events, newest at the bottom. */
export function TranscriptFeed({
  lines,
  startedAt,
  interim,
  expertName,
}: {
  lines: TranscriptLine[];
  startedAt: number;
  interim: string;
  expertName?: string;
}) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [lines.length, interim]);

  return (
    <div className="flex flex-col gap-4">
      {lines.length === 0 && !interim && (
        <p className="py-6 text-center text-sm text-subtle">The conversation will show up here.</p>
      )}
      {lines.map((l) =>
        l.speaker === "system" ? (
          <div
            key={l.id}
            className="flex items-center gap-2 rounded-xl border border-brand/20 bg-[linear-gradient(90deg,rgb(var(--mm-c1-rgb)/0.08),rgb(var(--mm-c3-rgb)/0.08))] px-3 py-2 text-xs text-fg"
          >
            <span className="text-brand">⚡</span>
            {l.text}
          </div>
        ) : (
          <Line key={l.id} line={l} time={clock(l.at - startedAt)} expertName={expertName} />
        ),
      )}
      {interim && (
        <Line
          line={{ id: -1, speaker: "prospect", name: "You", text: `${interim}…`, at: Date.now() }}
          time="now"
          ghost
        />
      )}
      <div ref={end} />
    </div>
  );
}

function Line({
  line,
  time,
  ghost,
  expertName,
}: {
  line: TranscriptLine;
  time: string;
  ghost?: boolean;
  expertName?: string;
}) {
  const who = line.speaker === "agent" ? "MetaMate AI" : line.speaker === "human" ? line.name || expertName : "You";
  return (
    <div className={cn("flex gap-3", ghost && "opacity-60")}>
      {line.speaker === "agent" ? (
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-line bg-canvas">
          <LogoMark className="size-5" />
        </span>
      ) : (
        <span
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold",
            line.speaker === "human" ? "bg-human text-white" : "bg-surface-3 text-muted",
          )}
        >
          {line.speaker === "human" ? (who ?? "?").slice(0, 2).toUpperCase() : "YOU"}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className={cn("text-sm font-semibold", line.speaker === "human" && "text-human")}>{who}</span>
          <span className="font-mono text-[11px] text-subtle">{time}</span>
        </div>
        <p className="mt-0.5 text-sm leading-6 text-fg">{line.text}</p>
      </div>
    </div>
  );
}

/** "Ask MetaMate anything…" */
export function AskInput({
  onSend,
  disabled,
  placeholder,
}: {
  onSend: (text: string) => void;
  disabled?: boolean;
  placeholder: string;
}) {
  const [text, setText] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const v = text.trim();
        if (!v) return;
        onSend(v);
        setText("");
      }}
      className="flex items-center gap-2 rounded-xl border border-line-strong bg-canvas p-1.5 pl-3 focus-within:border-brand"
    >
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        className="h-9 min-w-0 flex-1 bg-transparent text-sm text-fg placeholder:text-subtle focus:outline-none"
      />
      <button
        type="submit"
        disabled={disabled || !text.trim()}
        title="Send"
        className="bg-brand-gradient flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-white disabled:opacity-40"
      >
        <SendIcon className="size-4" />
      </button>
    </form>
  );
}

/** The labelled buttons under the shared screen. */
export function ControlBar({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex w-fit items-center gap-1 rounded-2xl border border-line bg-canvas/90 px-2 py-1.5 shadow-panel backdrop-blur">
      {children}
    </div>
  );
}

export function ControlButton({
  label,
  onClick,
  off,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  off?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      className={cn(
        "flex min-w-20 cursor-pointer flex-col items-center gap-1 rounded-xl px-3 py-1.5 text-xs transition disabled:cursor-not-allowed disabled:opacity-40",
        off ? "text-danger hover:bg-danger/10" : "text-fg hover:bg-surface-2",
      )}
    >
      {children}
      {label}
    </button>
  );
}

export { CameraIcon, MicIcon };

function clock(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

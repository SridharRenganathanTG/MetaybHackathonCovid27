"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/cn";
import type { Handoff } from "@/lib/demo/types";
import { CameraIcon, MicIcon } from "./icons";

/**
 * Right-hand panel once an expert joins: their video, your own video, and your mic and camera buttons.
 * The product keeps playing on the left.
 */
export function CallPanel({
  handoff,
  expertVideo,
  expertSpeaking,
  selfVideo,
  micOn,
  camOn,
  onToggleMic,
  onToggleCamera,
  disabled,
}: {
  handoff: Handoff;
  expertVideo: MediaStream | null;
  expertSpeaking: boolean;
  selfVideo: MediaStream | null;
  micOn: boolean;
  camOn: boolean;
  onToggleMic: () => void;
  onToggleCamera: () => void;
  disabled?: boolean;
}) {
  const name = handoff.name ?? "Teammate";

  return (
    <div className="flex h-full animate-[mm-slide-in_0.4s_ease-out] flex-col gap-3">
      <Tile
        stream={expertVideo}
        label={`${name} · ${handoff.role ?? ""}`}
        initials={name.slice(0, 2).toUpperCase()}
        speaking={expertSpeaking}
        tone="human"
      />
      <Tile stream={camOn ? selfVideo : null} label="You" initials="YOU" mirrored muted={!micOn} tone="brand" />

      <div className="flex items-center justify-center gap-3">
        <RoundButton
          on={micOn}
          onClick={onToggleMic}
          disabled={disabled}
          title={micOn ? "Mute your mic" : "Unmute your mic"}
        >
          <MicIcon off={!micOn} className="size-5" />
        </RoundButton>
        <RoundButton
          on={camOn}
          onClick={onToggleCamera}
          disabled={disabled}
          title={camOn ? "Turn your camera off" : "Turn your camera on"}
        >
          <CameraIcon off={!camOn} className="size-5" />
        </RoundButton>
      </div>

      <div className="mt-auto rounded-2xl border border-human/25 bg-canvas/90 p-3 shadow-panel backdrop-blur">
        <div className="text-[10px] font-semibold tracking-wider text-human uppercase">Your question</div>
        <p className="mt-1 text-sm text-fg">&ldquo;{handoff.question}&rdquo;</p>
      </div>
    </div>
  );
}

export function Tile({
  stream,
  label,
  initials,
  speaking,
  mirrored,
  muted,
  tone,
}: {
  stream: MediaStream | null;
  label: string;
  initials: string;
  speaking?: boolean;
  mirrored?: boolean;
  muted?: boolean;
  tone: "human" | "brand";
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
  }, [stream]);

  return (
    <div
      className={cn(
        "relative aspect-video overflow-hidden rounded-2xl border bg-[#1d2140] shadow-panel transition",
        speaking ? "border-human ring-2 ring-human/60" : "border-line",
      )}
    >
      {stream ? (
        <video
          ref={ref}
          autoPlay
          playsInline
          muted
          className={cn("h-full w-full object-cover", mirrored && "-scale-x-100")}
        />
      ) : (
        <div className="flex h-full items-center justify-center">
          <span
            className={cn(
              "flex size-16 items-center justify-center rounded-full text-lg font-semibold text-white",
              tone === "human" ? "bg-human" : "bg-brand-gradient",
              speaking && "animate-pulse",
            )}
          >
            {initials}
          </span>
        </div>
      )}
      <div className="absolute bottom-2 left-2 flex items-center gap-1.5 rounded-full bg-black/55 px-2 py-0.5 text-xs text-white backdrop-blur">
        {muted && <MicIcon off className="size-3.5 text-red-300" />}
        {label}
      </div>
    </div>
  );
}

export function RoundButton({
  on,
  children,
  ...props
}: {
  on: boolean;
  children: React.ReactNode;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "flex size-12 cursor-pointer items-center justify-center rounded-full shadow-panel transition disabled:cursor-not-allowed disabled:opacity-40",
        on ? "border border-line bg-canvas text-fg hover:bg-surface-2" : "bg-danger text-white hover:bg-danger/90",
      )}
    >
      {children}
    </button>
  );
}

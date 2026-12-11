"use client";

import { useState, type FormEvent } from "react";
import { cn } from "@/lib/cn";
import type { Handoff } from "@/lib/demo/types";
import { KeyboardIcon, MicIcon, SendIcon } from "./icons";

type AskBarProps = {
  /** Who the line belongs to, e.g. "MetaMate" or "Priya · Sales" */
  speakerName: string;
  speakerTone: "agent" | "human" | "prospect";
  statusText: string;
  active: boolean;
  caption: string | null;
  handoff: Handoff | null;
  listening: boolean;
  sttSupported: boolean;
  onToggleMic: () => void;
  onSend: (text: string) => void;
  disabled?: boolean;
};

/** Floating glass bar over the product: who is talking, live captions, and the mic. */
export function AskBar({
  speakerName,
  speakerTone,
  statusText,
  active,
  caption,
  handoff,
  listening,
  sttSupported,
  onToggleMic,
  onSend,
  disabled,
}: AskBarProps) {
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");

  function submit(e: FormEvent) {
    e.preventDefault();
    const value = text.trim();
    if (!value) return;
    onSend(value);
    setText("");
    setTyping(false);
  }

  return (
    <div className="flex w-full max-w-3xl items-center gap-4 rounded-[28px] border border-line bg-canvas/90 py-3 pr-3 pl-4 shadow-panel backdrop-blur-xl">
      <AvatarStack
        handoff={handoff}
        agentActive={active && speakerTone === "agent"}
        humanActive={active && speakerTone === "human"}
      />

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-xs">
          <span className={cn("font-semibold", speakerTone === "human" ? "text-human" : "text-fg")}>{speakerName}</span>
          <Waveform active={active} tone={speakerTone} />
          <span className="truncate text-subtle">{statusText}</span>
        </div>

        {typing ? (
          <form onSubmit={submit} className="mt-1 flex items-center gap-2">
            <input
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setTyping(false)}
              placeholder="Type your question and press Enter…"
              className="h-9 min-w-0 flex-1 rounded-lg border border-line-strong bg-surface-2 px-3 text-sm text-fg placeholder:text-subtle focus:border-brand focus:outline-none"
            />
            <button
              type="submit"
              disabled={!text.trim()}
              className="bg-brand-gradient flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-white disabled:opacity-40"
              title="Send"
            >
              <SendIcon className="size-4" />
            </button>
          </form>
        ) : (
          <p className="mt-0.5 line-clamp-2 min-h-6 text-[17px] leading-snug text-fg">
            {caption ?? (listening ? <span className="text-subtle">Ask anything, I&apos;m listening…</span> : "")}
          </p>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => setTyping((t) => !t)}
          disabled={disabled}
          title="Type instead"
          className={cn(
            "flex size-10 cursor-pointer items-center justify-center rounded-full transition disabled:opacity-40",
            typing ? "bg-brand-soft text-brand-light" : "text-muted hover:bg-surface-3 hover:text-fg",
          )}
        >
          <KeyboardIcon className="size-5" />
        </button>
        <button
          type="button"
          onClick={onToggleMic}
          disabled={!sttSupported || disabled}
          title={sttSupported ? (listening ? "Mute your mic" : "Turn on your mic") : "Voice needs Chrome. Type instead."}
          className={cn(
            "relative flex size-12 cursor-pointer items-center justify-center rounded-full transition disabled:cursor-not-allowed disabled:opacity-40",
            listening ? "bg-success text-white" : "bg-surface-3 text-danger hover:bg-danger/20",
          )}
        >
          {listening && <span className="absolute -inset-1 animate-ping rounded-full border-2 border-success/40" />}
          <MicIcon off={!listening} className="size-5" />
        </button>
      </div>
    </div>
  );
}

function AvatarStack({
  handoff,
  agentActive,
  humanActive,
}: {
  handoff: Handoff | null;
  agentActive: boolean;
  humanActive: boolean;
}) {
  return (
    <div className="flex shrink-0 items-center">
      <div className="relative">
        {agentActive && <span className="absolute -inset-1.5 animate-ping rounded-full bg-brand/30" />}
        <div className={cn("bg-brand-gradient relative size-11 rounded-full", agentActive && "shadow-glow")} />
      </div>
      {handoff &&
        (handoff.status === "requested" ? (
          // Only requested: nobody is shown as joining until a collaboration service confirms it.
          <span
            className="-ml-2.5 flex size-11 items-center justify-center rounded-full border-2 border-dashed border-human/40 bg-surface text-sm text-human ring-[3px] ring-surface"
            title="A colleague was requested. Nobody has joined yet."
          >
            ?
          </span>
        ) : (
          <div className="relative -ml-2.5">
            {humanActive && <span className="absolute -inset-1.5 animate-ping rounded-full bg-human/30" />}
            <div className="relative flex size-11 items-center justify-center rounded-full bg-human-soft text-sm font-semibold text-human ring-[3px] ring-surface">
              {(handoff.name ?? "?").slice(0, 2).toUpperCase()}
            </div>
          </div>
        ))}
    </div>
  );
}

/** Small animated bars next to the speaker's name. */
function Waveform({ active, tone }: { active: boolean; tone: "agent" | "human" | "prospect" }) {
  const color = tone === "human" ? "bg-human" : tone === "prospect" ? "bg-success" : "bg-brand-light";
  return (
    <span className="flex h-3 items-center gap-[2px]" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <span
          key={i}
          className={cn("w-[2.5px] rounded-full", active ? color : "bg-subtle/60")}
          style={
            active
              ? { height: "100%", animation: `mm-wave 0.9s ease-in-out ${i * 0.12}s infinite` }
              : { height: i % 2 ? "40%" : "65%" }
          }
        />
      ))}
    </span>
  );
}

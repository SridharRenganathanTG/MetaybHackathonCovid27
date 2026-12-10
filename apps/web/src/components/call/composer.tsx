"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

type ComposerProps = {
  onSend: (text: string) => void;
  listening: boolean;
  sttSupported: boolean;
  onToggleMic: () => void;
  voiceOn: boolean;
  onToggleVoice: () => void;
  disabled?: boolean;
};

/** Mic toggle + a text box. The text box is the backup when voice fails (noise, Wi-Fi, accents). */
export function Composer({
  onSend,
  listening,
  sttSupported,
  onToggleMic,
  voiceOn,
  onToggleVoice,
  disabled,
}: ComposerProps) {
  const [text, setText] = useState("");

  function submit(e: FormEvent) {
    e.preventDefault();
    const value = text.trim();
    if (!value) return;
    onSend(value);
    setText("");
  }

  return (
    <form onSubmit={submit} className="flex items-center gap-2">
      <button
        type="button"
        onClick={onToggleMic}
        disabled={!sttSupported || disabled}
        title={sttSupported ? (listening ? "Turn mic off" : "Turn mic on") : "Voice input needs Chrome"}
        className={cn(
          "flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full border transition disabled:cursor-not-allowed disabled:opacity-40",
          listening
            ? "border-success/50 bg-success/15 text-success"
            : "border-line-strong bg-surface-2 text-muted hover:text-fg",
        )}
      >
        <MicIcon off={!listening} />
      </button>

      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        disabled={disabled}
        placeholder={listening ? "Speak, or type your question…" : "Type your question…"}
        className="h-10 min-w-0 flex-1 rounded-lg border border-line-strong bg-surface-2 px-3 text-sm text-fg placeholder:text-subtle focus:border-brand focus:outline-none disabled:opacity-50"
      />

      <Button type="submit" disabled={disabled || !text.trim()}>
        Send
      </Button>

      <button
        type="button"
        onClick={onToggleVoice}
        title={voiceOn ? "Mute MetaMate's voice" : "Unmute MetaMate's voice"}
        className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full border border-line-strong bg-surface-2 text-muted transition hover:text-fg"
      >
        <SpeakerIcon off={!voiceOn} />
      </button>
    </form>
  );
}

function MicIcon({ off }: { off: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      {off && <path d="M4 4l16 16" />}
    </svg>
  );
}

function SpeakerIcon({ off }: { off: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M11 5L6 9H3v6h3l5 4V5z" />
      {off ? <path d="M16 9l5 6M21 9l-5 6" /> : <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />}
    </svg>
  );
}

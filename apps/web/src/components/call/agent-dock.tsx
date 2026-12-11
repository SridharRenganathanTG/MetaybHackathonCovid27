"use client";

import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { cn } from "@/lib/cn";
import type { Handoff } from "@/lib/demo/types";
import { KeyboardIcon, MicIcon, SendIcon } from "./icons";

type AskBarProps = {
  /** Who the line belongs to, e.g. "MetaMate" or "Vinayaka · Sales" */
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
  /** Hidden while an expert is on the call: the mic then lives in the side panel. */
  showMic?: boolean;
};

/** Bottom of the call: plain captions in the middle, mic and keyboard in the bottom-right corner. */
export function AskBar({
  speakerTone,
  caption,
  listening,
  sttSupported,
  onToggleMic,
  onSend,
  disabled,
  showMic = true,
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
    <>
      {/* Just the words, like TV captions: no box, no name. A soft white halo keeps them readable over the product. */}
      <div className="w-full max-w-4xl px-2 text-center">
        {typing ? (
          <form
            onSubmit={submit}
            className="mx-auto flex max-w-xl items-center gap-2 rounded-2xl border border-line bg-canvas/95 p-1.5 shadow-panel backdrop-blur"
          >
            <input
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setTyping(false)}
              placeholder="Type your question and press Enter…"
              className="h-9 min-w-0 flex-1 rounded-lg bg-transparent px-3 text-sm text-fg placeholder:text-subtle focus:outline-none"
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
          caption && (
            <PagedCaption
              text={caption}
              follow={speakerTone === "prospect"}
              className={speakerTone === "human" ? "text-human" : speakerTone === "prospect" ? "text-muted" : "text-fg"}
            />
          )
        )}
      </div>

      {/* Mic and keyboard sit apart, in the bottom-right corner */}
      <div className="absolute top-1/2 right-0 flex -translate-y-1/2 items-center gap-2 rounded-full border border-line bg-canvas/90 p-1.5 shadow-panel backdrop-blur-xl">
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
        {showMic && (
          <button
            type="button"
            onClick={onToggleMic}
            disabled={!sttSupported || disabled}
            title={
              sttSupported ? (listening ? "Mute your mic" : "Turn on your mic") : "Voice needs Chrome. Type instead."
            }
            className={cn(
              "relative flex size-11 cursor-pointer items-center justify-center rounded-full transition disabled:cursor-not-allowed disabled:opacity-40",
              listening ? "bg-success text-white" : "bg-surface-3 text-danger hover:bg-danger/20",
            )}
          >
            {listening && <span className="absolute -inset-1 animate-ping rounded-full border-2 border-success/40" />}
            <MicIcon off={!listening} className="size-5" />
          </button>
        )}
      </div>
    </>
  );
}

// About how fast the voice reads: each line stays up for its words at this pace.
const WORDS_PER_SEC = 2.6;
const MIN_PAGE_MS = 1500;

/** Captions like a TV: one line at a time; when the voice gets past it, the next line replaces it.
 *  While the prospect is talking (follow), the latest line is shown instead. */
function PagedCaption({ text, follow, className }: { text: string; follow: boolean; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [pages, setPages] = useState<string[]>([text]);
  const [index, setIndex] = useState(0);

  // Break the text into one-line pages that fit the caption's real width and font.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const style = getComputedStyle(el);
      const ctx = document.createElement("canvas").getContext("2d");
      if (!ctx || !el.clientWidth) return setPages([text]);
      ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const lines: string[] = [];
      let line = "";
      for (const word of text.split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${word}` : word;
        if (line && ctx.measureText(next).width > el.clientWidth - 4) {
          lines.push(line);
          line = word;
        } else line = next;
      }
      if (line) lines.push(line);
      const out: string[] = [];
      for (const l of lines) out.push(l);
      setPages(out.length ? out : [""]);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);

  // New text starts from the first page; live speech jumps to the latest page.
  useEffect(() => setIndex(follow ? Math.max(0, pages.length - 1) : 0), [text, follow, pages.length]);

  useEffect(() => {
    if (follow || index >= pages.length - 1) return;
    const words = pages[index]!.split(/\s+/).length;
    const t = setTimeout(() => setIndex((i) => i + 1), Math.max(MIN_PAGE_MS, (words / WORDS_PER_SEC) * 1000));
    return () => clearTimeout(t);
  }, [index, pages, follow]);

  return (
    <p
      ref={ref}
      className={cn("truncate text-base leading-relaxed font-light", className)}
      style={{
        textShadow: "0 0 3px #fff, 0 0 8px #fff, 0 0 16px rgb(255 255 255 / 0.9)",
      }}
    >
      <span key={index} className="animate-[mm-caption_0.3s_ease-out]">
        {pages[Math.min(index, pages.length - 1)]}
      </span>
    </p>
  );
}

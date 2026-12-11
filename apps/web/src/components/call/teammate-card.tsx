"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { departmentLabel, type Handoff } from "@/lib/demo/types";

/** What the invite is doing; only LiveKit's join event (status "joined") says anyone joined. */
export function inviteLine(handoff: Handoff): string {
  const i = handoff.invite;
  if (!i) return "Your question is recorded with a brief. Nobody has joined yet.";
  if (i.status === "sending") return "Sending the invite to the team…";
  if (i.status === "sent") {
    const who = `${i.recipients ?? 0} colleague${i.recipients === 1 ? "" : "s"}`;
    return `Invite ${i.via === "calendar" ? "sent by calendar" : "emailed"} to ${who}. Waiting for someone to join.`;
  }
  return `The invite could not be sent${i.reason ? ` (${i.reason})` : ""}. Share the link below.`;
}

/**
 * Slides in from the right when MetaMate asks for a colleague.
 * "requested" only says the request was recorded: nobody is shown as joining until a "human.joined"
 * event confirms it. Then it shrinks to a small pill.
 */
export function TeammateCard({
  handoff,
  compact,
  video,
  sessionId,
}: {
  handoff: Handoff;
  compact: boolean;
  /** Phase 7: the expert's camera from LiveKit, shown once they have joined. */
  video?: MediaStream | null;
  /** For the watch-only join link; experts who speak get a keyed link in the team's invite. */
  sessionId?: string;
}) {
  const dept = departmentLabel[handoff.department];
  const [copied, setCopied] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = video ?? null;
  }, [video, handoff.status]);

  if (handoff.status === "joined" && compact) {
    return (
      <div className="animate-[mm-slide-in_0.4s_ease-out] flex items-center gap-2 rounded-full border border-human/30 bg-canvas/90 py-1 pr-3 pl-1 text-sm shadow-panel backdrop-blur-xl">
        <span className="flex size-7 items-center justify-center rounded-full bg-human-soft text-xs font-semibold text-human">
          {(handoff.name ?? "?").slice(0, 2).toUpperCase()}
        </span>
        <span className="font-medium">{handoff.name}</span>
        <span className="text-subtle">· {handoff.role}</span>
        <span className="ml-1 size-2 rounded-full bg-success" />
      </div>
    );
  }

  const joined = handoff.status === "joined";

  return (
    <div className="w-full animate-[mm-slide-in_0.45s_ease-out] rounded-2xl border border-human/30 bg-canvas/95 p-4 shadow-panel backdrop-blur-xl">
      <div className="flex items-center gap-3">
        {joined ? (
          <span className="flex size-10 items-center justify-center rounded-full bg-human-soft text-sm font-semibold text-human">
            {(handoff.name ?? "?").slice(0, 2).toUpperCase()}
          </span>
        ) : (
          <span className="flex size-10 items-center justify-center rounded-full border-2 border-human/40 text-base text-human">
            ?
          </span>
        )}
        <div className="min-w-0">
          <div className={cn("text-sm font-semibold", joined ? "text-fg" : "text-human")}>
            {joined ? `${handoff.name} from ${handoff.role} joined` : `${dept} colleague requested`}
          </div>
          <div className="text-xs text-muted">
            {joined ? "They have the full brief" : inviteLine(handoff)}
          </div>
        </div>
      </div>

      {joined && video && (
        <video ref={videoRef} autoPlay playsInline muted className="mt-3 aspect-video w-full rounded-xl bg-surface object-cover" />
      )}

      <div className="mt-3 rounded-xl bg-human-soft px-3 py-2.5">
        <div className="text-[10px] font-semibold tracking-wider text-human uppercase">Your question</div>
        <p className="mt-0.5 text-sm text-fg">&ldquo;{handoff.question}&rdquo;</p>
      </div>

      {!joined && sessionId && (
        // Watch-only link: speaking needs the escalation key in the team's emailed invite (/api/token checks it).
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(`${window.location.origin}/join/${sessionId}`);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
          className="mt-3 w-full cursor-pointer rounded-lg border border-human/30 py-1.5 text-xs font-medium text-human transition hover:bg-human-soft"
        >
          {copied ? "Link copied" : "Copy watch-only link to the call"}
        </button>
      )}
    </div>
  );
}

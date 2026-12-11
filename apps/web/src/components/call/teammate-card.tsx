"use client";

import { useState } from "react";
import { cn } from "@/lib/cn";
import { departmentLabel, type Handoff } from "@/lib/demo/types";

/**
 * Slides in from the right when MetaMate brings someone in.
 * Shows the brief while they join, then shrinks to a small pill once they're on the call.
 */
export function TeammateCard({
  handoff,
  compact,
  sessionId,
}: {
  handoff: Handoff;
  compact: boolean;
  sessionId: string;
}) {
  const dept = departmentLabel[handoff.department];
  const [copied, setCopied] = useState(false);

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
          <span className="size-10 animate-spin rounded-full border-2 border-human/25 border-t-human" />
        )}
        <div className="min-w-0">
          <div className={cn("text-sm font-semibold", joined ? "text-fg" : "text-human")}>
            {joined ? `${handoff.name} from ${handoff.role} joined` : `Bringing in ${dept}`}
          </div>
          <div className="text-xs text-muted">{joined ? "They have the full brief" : "Sending them a brief now"}</div>
        </div>
      </div>

      <div className="mt-3 rounded-xl bg-human-soft px-3 py-2.5">
        <div className="text-[10px] font-semibold tracking-wider text-human uppercase">Your question</div>
        <p className="mt-0.5 text-sm text-fg">&ldquo;{handoff.question}&rdquo;</p>
      </div>

      {!joined && (
        // Until the Slack alert exists, a teammate joins from this link (on their phone or laptop).
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(`${window.location.origin}/join/${sessionId}`);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
          className="mt-3 w-full cursor-pointer rounded-lg border border-human/30 py-1.5 text-xs font-medium text-human transition hover:bg-human-soft"
        >
          {copied ? "Link copied" : "Copy invite link for the expert"}
        </button>
      )}
    </div>
  );
}

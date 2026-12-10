import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/**
 * Video-style tiles (16:9). Today they show avatars.
 * With LiveKit, the human and prospect tiles render their <video> inside the same frame.
 */

function Tile({
  className,
  name,
  status,
  statusClass,
  children,
}: {
  className?: string;
  name: string;
  status?: string;
  statusClass?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("relative aspect-video overflow-hidden rounded-xl border transition", className)}>
      <div className="absolute inset-0 flex items-center justify-center">{children}</div>
      <div className="absolute right-2 bottom-2 left-2 flex items-center justify-between gap-2">
        <span className="truncate rounded-md bg-canvas/75 px-2 py-0.5 text-xs font-medium text-fg backdrop-blur">
          {name}
        </span>
        {status && (
          <span className={cn("truncate rounded-md bg-canvas/75 px-2 py-0.5 text-xs backdrop-blur", statusClass)}>
            {status}
          </span>
        )}
      </div>
    </div>
  );
}

export function AgentTile({ speaking, statusText }: { speaking: boolean; statusText: string }) {
  return (
    <Tile
      name="MetaMate"
      status={statusText}
      statusClass="text-brand-light"
      className={speaking ? "border-brand/70 bg-brand-soft shadow-glow" : "border-line bg-surface"}
    >
      <div className="relative">
        {speaking && <span className="absolute -inset-2 animate-ping rounded-full bg-brand/25" />}
        <div className="bg-brand-gradient relative size-16 rounded-full shadow-glow" />
      </div>
    </Tile>
  );
}

export function ProspectTile({ listening }: { listening: boolean }) {
  return (
    <Tile
      name="You"
      status={listening ? "Mic on" : "Mic off"}
      statusClass={listening ? "text-success" : "text-subtle"}
      className={listening ? "border-success/40 bg-surface" : "border-line bg-surface"}
    >
      <div className="flex size-14 items-center justify-center rounded-full bg-surface-3 text-base font-semibold text-muted">
        You
      </div>
    </Tile>
  );
}

export function HumanTile({
  status,
  name,
  role,
  department,
}: {
  status: "requested" | "joined";
  name?: string;
  role?: string;
  department: string;
}) {
  if (status === "requested") {
    return (
      <Tile
        name={department}
        status="Sharing a brief…"
        statusClass="text-human"
        className="border-dashed border-human/60 bg-human-soft"
      >
        <div className="flex flex-col items-center gap-2">
          <span className="size-10 animate-spin rounded-full border-2 border-human/25 border-t-human" />
          <span className="text-sm font-medium text-human">Bringing in {department}</span>
        </div>
      </Tile>
    );
  }

  return (
    <Tile
      name={`${name} · ${role}`}
      status="Joined with brief"
      statusClass="text-human"
      className="border-human/60 bg-human-soft"
    >
      <div className="flex size-16 items-center justify-center rounded-full bg-human/25 text-lg font-semibold text-human">
        {(name ?? "?").slice(0, 2).toUpperCase()}
      </div>
    </Tile>
  );
}

"use client";

import { useEffect, useRef } from "react";
import type { TranscriptLine } from "@/lib/demo/types";
import { cn } from "@/lib/cn";

const nameColor = {
  agent: "text-brand-light",
  human: "text-human",
  prospect: "text-fg",
  system: "text-subtle",
};

/** Transcript strip under the product screen. The newest line is brightest, like live captions. */
export function Transcript({ lines, interim }: { lines: TranscriptLine[]; interim: string }) {
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [lines.length, interim]);

  const lastSpoken = [...lines].reverse().find((l) => l.speaker !== "system")?.id;

  return (
    <div className="h-full space-y-1.5 overflow-y-auto pr-1">
      {lines.length === 0 && !interim && <p className="text-sm text-subtle">Captions will appear here.</p>}

      {lines.map((line) =>
        line.speaker === "system" ? (
          <div key={line.id} className="flex items-center gap-2 py-0.5 text-xs text-subtle">
            <span className="h-px flex-1 bg-line" />
            {line.text}
            <span className="h-px flex-1 bg-line" />
          </div>
        ) : (
          <p
            key={line.id}
            className={cn(
              "leading-6 transition",
              line.id === lastSpoken && !interim ? "text-base text-fg" : "text-sm text-muted",
            )}
          >
            <span className={cn("mr-1.5 font-medium", nameColor[line.speaker])}>{line.name}:</span>
            {line.text}
          </p>
        ),
      )}

      {interim && (
        <p className="text-base leading-6 text-fg/70 italic">
          <span className="mr-1.5 font-medium not-italic">You:</span>
          {interim}…
        </p>
      )}
      <div ref={endRef} />
    </div>
  );
}

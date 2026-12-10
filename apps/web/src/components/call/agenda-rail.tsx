import { cn } from "@/lib/cn";

type Chapter = { id: string; label: string };

/** The demo's agenda. Ticks fill in as MetaMate covers each part; click one to jump there. */
export function AgendaRail({
  chapters,
  current,
  visited,
  onPick,
  disabled,
}: {
  chapters: Chapter[];
  current: string;
  visited: string[];
  onPick: (chapter: Chapter) => void;
  disabled?: boolean;
}) {
  return (
    <nav className="flex items-center gap-1 rounded-full border border-white/10 bg-surface/80 p-1 shadow-panel backdrop-blur-xl">
      {chapters.map((c, i) => {
        const isCurrent = c.id === current;
        const done = visited.includes(c.id);
        return (
          <div key={c.id} className="flex items-center">
            {i > 0 && <span className={cn("mx-0.5 h-px w-3", done ? "bg-brand/60" : "bg-line-strong")} />}
            <button
              type="button"
              disabled={disabled || isCurrent}
              onClick={() => onPick(c)}
              title={isCurrent ? "Showing now" : `Show me ${c.label}`}
              className={cn(
                "flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition disabled:cursor-default",
                isCurrent
                  ? "bg-brand-gradient text-white shadow-glow"
                  : done
                    ? "text-brand-light hover:bg-surface-3"
                    : "text-subtle hover:bg-surface-3 hover:text-fg",
              )}
            >
              <span
                className={cn(
                  "flex size-4 items-center justify-center rounded-full text-[9px]",
                  isCurrent ? "bg-white/25" : done ? "bg-brand/25" : "border border-line-strong",
                )}
              >
                {done && !isCurrent ? "✓" : i + 1}
              </span>
              {c.label}
            </button>
          </div>
        );
      })}
    </nav>
  );
}

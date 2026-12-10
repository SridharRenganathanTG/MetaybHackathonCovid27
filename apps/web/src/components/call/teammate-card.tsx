import { cn } from "@/lib/cn";
import { departmentLabel, type Handoff } from "@/lib/demo/types";

/**
 * Slides in from the right when MetaMate brings someone in.
 * Shows the brief while they join, then shrinks to a small pill once they're on the call.
 */
export function TeammateCard({ handoff, compact }: { handoff: Handoff; compact: boolean }) {
  const dept = departmentLabel[handoff.department];

  if (handoff.status === "joined" && compact) {
    return (
      <div className="animate-[mm-slide-in_0.4s_ease-out] flex items-center gap-2 rounded-full border border-human/40 bg-surface/85 py-1 pr-3 pl-1 text-sm shadow-panel backdrop-blur-xl">
        <span className="flex size-7 items-center justify-center rounded-full bg-[#3a2420] text-xs font-semibold text-human">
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
    <div className="w-80 animate-[mm-slide-in_0.45s_ease-out] rounded-2xl border border-human/40 bg-surface/90 p-4 shadow-panel backdrop-blur-xl">
      <div className="flex items-center gap-3">
        {joined ? (
          <span className="flex size-10 items-center justify-center rounded-full bg-[#3a2420] text-sm font-semibold text-human">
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
    </div>
  );
}

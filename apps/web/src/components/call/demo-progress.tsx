import { useState } from "react";
import { cn } from "@/lib/cn";
import type { DemoItem, PrepStage, PreparedProduct, WorkflowView } from "@/lib/demo/types";

/** Graph mode only: what the page shows about preparing the product and running the planned demo. */

export type PrepState = {
  stages: Record<PrepStage, { status: "pending" | "running" | "done"; ms?: number }>;
  failed: { message: string; stage?: string } | null;
};

export const initialPrep = (): PrepState => ({
  stages: { explore: { status: "pending" }, analyze: { status: "pending" }, graph: { status: "pending" } },
  failed: null,
});

const STAGE_LABEL: Record<PrepStage, string> = {
  explore: "Exploring the product",
  analyze: "Understanding what it does",
  graph: "Mapping what can be shown",
};

/** Centered card while the discovery API prepares the product, or when it could not. */
export function PrepPanel({ prep, productName, onRetry }: { prep: PrepState; productName: string; onRetry: () => void }) {
  return (
    <div className="w-full max-w-sm rounded-2xl border border-line bg-canvas/95 p-5 text-left shadow-panel backdrop-blur-xl">
      <div className="text-sm font-semibold">
        {prep.failed ? `Could not prepare ${productName}` : `Preparing ${productName}`}
      </div>
      <ol className="mt-3 flex flex-col gap-2">
        {(Object.keys(STAGE_LABEL) as PrepStage[]).map((stage) => {
          const s = prep.stages[stage];
          const failedHere = prep.failed && (prep.failed.stage === stage || (!prep.failed.stage && s.status === "running"));
          return (
            <li key={stage} className="flex items-center gap-2.5 text-sm">
              <span
                className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-full text-[10px]",
                  failedHere
                    ? "bg-danger/20 text-danger"
                    : s.status === "done"
                      ? "bg-brand/25 text-brand-light"
                      : s.status === "running"
                        ? "animate-spin border-2 border-brand/25 border-t-brand"
                        : "border border-line-strong",
                )}
              >
                {failedHere ? "✕" : s.status === "done" ? "✓" : ""}
              </span>
              <span className={s.status === "pending" && !failedHere ? "text-subtle" : "text-fg"}>{STAGE_LABEL[stage]}</span>
              {s.ms !== undefined && <span className="ml-auto text-xs text-subtle">{(s.ms / 1000).toFixed(1)} s</span>}
            </li>
          );
        })}
      </ol>
      {prep.failed && (
        <>
          <p className="mt-3 rounded-xl bg-danger/10 px-3 py-2 text-xs text-danger">{prep.failed.message}</p>
          <button
            type="button"
            onClick={onRetry}
            className="mt-3 cursor-pointer rounded-full border border-line-strong px-3 py-1.5 text-xs font-medium hover:bg-surface-2"
          >
            Try again
          </button>
        </>
      )}
    </div>
  );
}

/** What the discovery API learned about the product. Every field comes from the API, not the model. */
export function ProductCard({ product }: { product: PreparedProduct }) {
  return (
    <div className="w-72 rounded-2xl border border-line bg-canvas/90 p-4 shadow-panel backdrop-blur-xl">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-sm font-semibold">{product.name}</span>
        {product.category && <span className="shrink-0 text-[10px] tracking-wider text-subtle uppercase">{product.category}</span>}
      </div>
      {product.businessPurpose && <p className="mt-1.5 line-clamp-3 text-xs text-muted">{product.businessPurpose}</p>}
      <div className="mt-2.5 flex gap-3 text-xs">
        <span className="text-brand-light">{product.demoReady.length} ready to show</span>
        {product.needsAssistance.length > 0 && (
          <span className="text-human">{product.needsAssistance.length} need a colleague</span>
        )}
      </div>
      <div className="mt-1 text-[10px] text-subtle">
        Prepared from {product.pages} page{product.pages === 1 ? "" : "s"} in {(product.totalMs / 1000).toFixed(1)} s
      </div>
    </div>
  );
}

const ITEM_MARK: Record<DemoItem["status"], { mark: string; className: string; label: string }> = {
  pending: { mark: "", className: "border border-line-strong", label: "Coming up" },
  active: { mark: "", className: "animate-pulse bg-brand/40", label: "Showing now" },
  verified: { mark: "✓", className: "bg-brand/25 text-brand-light", label: "Shown and checked on screen" },
  failed: { mark: "✕", className: "bg-danger/20 text-danger", label: "Could not be shown" },
  skipped: { mark: "–", className: "bg-warning/20 text-warning", label: "Skipped" },
  escalated: { mark: "?", className: "bg-human-soft text-human", label: "Needs a colleague" },
};

/** The planned demo: its requirement and each capability's progress. */
export function DemoProgress({
  workflow,
  items,
  step,
  outcome,
  narration,
}: {
  workflow: WorkflowView;
  items: DemoItem[];
  step: number;
  outcome: string | null;
  narration: string | null;
}) {
  // Collapsed by default: a small pill that keeps the product itself in view. Counted in screens, not internal steps.
  const [open, setOpen] = useState(false);
  void step;
  const done = items.filter((i) => i.status !== "pending" && i.status !== "active").length;
  const current = items.find((i) => i.status === "active") ?? null;
  const summary = outcome
    ? `Demo ${outcomeLabel(outcome)}`
    : items.length > 0
      ? `Showing ${Math.min(done + 1, items.length)} of ${items.length}${current ? ` · ${current.name}` : ""}`
      : "Planning the walkthrough";
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Show the walkthrough plan"
        className="flex max-w-72 cursor-pointer items-center gap-2 rounded-full border border-line bg-canvas/85 px-3 py-1.5 text-xs text-fg shadow-panel backdrop-blur-xl"
      >
        <span className={cn("size-2 shrink-0 rounded-full", outcome ? "bg-brand-light" : "animate-pulse bg-brand")} />
        <span className="truncate">{summary}</span>
      </button>
    );
  }
  return (
    <div className="w-72 rounded-2xl border border-line bg-canvas/90 p-4 shadow-panel backdrop-blur-xl">
      <button
        type="button"
        onClick={() => setOpen(false)}
        title="Hide"
        className="flex w-full cursor-pointer items-center justify-between text-[10px] font-semibold tracking-wider text-subtle uppercase"
      >
        <span>{summary}</span>
        <span aria-hidden>▾</span>
      </button>
      <p className="mt-1 line-clamp-2 text-sm text-fg">{workflow.requirement}</p>
      {items.length > 0 && (
        <ol className="mt-2.5 flex flex-col gap-1.5">
          {items.map((item) => {
            const m = ITEM_MARK[item.status];
            return (
              <li key={item.name} className="flex items-center gap-2 text-xs" title={m.label}>
                <span className={cn("flex size-4 shrink-0 items-center justify-center rounded-full text-[9px]", m.className)}>
                  {m.mark}
                </span>
                <span className={cn("truncate", item.status === "pending" ? "text-subtle" : "text-fg")}>{item.name}</span>
              </li>
            );
          })}
        </ol>
      )}
      {narration && (
        <p className="mt-2.5 border-t border-line pt-2 text-[11px] text-muted" title="MetaMate checked the screen before saying this">
          <span className="font-semibold text-brand-light">✓ Checked on screen · </span>
          <span className="line-clamp-2">{narration}</span>
        </p>
      )}
    </div>
  );
}

function outcomeLabel(outcome: string) {
  switch (outcome) {
    case "completed":
      return "finished";
    case "interrupted":
      return "paused for your question";
    case "limit":
      return "stopped at its time limit";
    case "aborted":
      return "stopped after a step failed";
    case "rejected":
      return "not run: the plan failed its safety checks";
    default:
      return outcome.replace(/_/g, " ");
  }
}

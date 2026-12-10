import type { ComponentProps } from "react";
import { cn } from "@/lib/cn";

type Tone = "neutral" | "brand" | "human" | "success" | "warning" | "danger";

const tones: Record<Tone, { box: string; dot: string }> = {
  neutral: { box: "border-line-strong bg-surface-2 text-muted", dot: "bg-subtle" },
  brand: { box: "border-brand/30 bg-brand-soft text-brand-light", dot: "bg-brand" },
  human: { box: "border-human/30 bg-human-soft text-human", dot: "bg-human" },
  success: { box: "border-success/30 bg-success/10 text-success", dot: "bg-success" },
  warning: { box: "border-warning/30 bg-warning/10 text-warning", dot: "bg-warning" },
  danger: { box: "border-danger/30 bg-danger/10 text-danger", dot: "bg-danger" },
};

type BadgeProps = ComponentProps<"span"> & { tone?: Tone; dot?: boolean; pulse?: boolean };

export function Badge({ tone = "neutral", dot, pulse, className, children, ...props }: BadgeProps) {
  const t = tones[tone];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium",
        t.box,
        className,
      )}
      {...props}
    >
      {dot && (
        <span className="relative flex size-1.5">
          {pulse && <span className={cn("absolute inline-flex size-full animate-ping rounded-full opacity-75", t.dot)} />}
          <span className={cn("relative inline-flex size-1.5 rounded-full", t.dot)} />
        </span>
      )}
      {children}
    </span>
  );
}

import { cn } from "@/lib/cn";

/** The mark: a solid blue circle (MetaMate) overlapping a violet ring (the human teammate). */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn("size-7", className)} aria-hidden="true">
      <defs>
        <linearGradient id="mm-mark-gradient" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#3d6bff" />
          <stop offset="100%" stopColor="#2fa8e6" />
        </linearGradient>
      </defs>
      <circle cx="12" cy="16" r="9" fill="url(#mm-mark-gradient)" />
      <circle cx="21" cy="16" r="8" fill="none" stroke="#a78bfa" strokeWidth="2.5" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <LogoMark />
      <span className="text-[17px] font-semibold tracking-tight text-fg">MetaMate</span>
    </span>
  );
}

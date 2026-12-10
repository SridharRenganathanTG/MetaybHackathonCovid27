import Image from "next/image";
import { cn } from "@/lib/cn";

/** The MetaMate "M" mark (public/metamate-mark.png, transparent background). */
export function LogoMark({ className }: { className?: string }) {
  return (
    <Image
      src="/metamate-mark.png"
      alt=""
      width={64}
      height={64}
      priority
      className={cn("size-8 object-contain", className)}
    />
  );
}

/** Mark + wordmark. "Meta" in white, "Mate" in the logo gradient, like the logo. */
export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <LogoMark />
      <span className="text-[18px] font-semibold tracking-tight text-fg">
        Meta<span className="text-gradient">Mate</span>
      </span>
    </span>
  );
}

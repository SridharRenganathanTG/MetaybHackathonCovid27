"use client";
// Loading feedback for admin navigation: a progress bar across the top while a link or the filter form is loading.
import Link, { useLinkStatus } from "next/link";
import type { ComponentProps } from "react";
import { useFormStatus } from "react-dom";
import { cn } from "@/lib/cn";

const Bar = () => <span aria-hidden className="mm-progress fixed inset-x-0 top-0 z-50 h-0.5 bg-brand shadow-glow" />;

function Pending({ spin }: { spin?: boolean }) {
  const { pending } = useLinkStatus();
  return (
    <>
      {spin && (
        <span
          aria-hidden
          className={cn(
            "size-3 animate-spin rounded-full border-2 border-current/25 border-t-current transition-opacity",
            pending ? "opacity-100" : "opacity-0",
          )}
        />
      )}
      {pending && <Bar />}
    </>
  );
}

/** A Link that shows a top progress bar (and, with spin, a spinner) while its page loads. */
export function NavLink({ spin, children, ...props }: ComponentProps<typeof Link> & { spin?: boolean }) {
  return (
    <Link {...props}>
      {children}
      <Pending spin={spin} />
    </Link>
  );
}

/** The filter form's submit button: says "Searching…" and shows the progress bar while results load. */
export function SubmitButton({ className }: { className?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={className} disabled={pending}>
      {pending ? "Searching…" : "Apply"}
      {pending && <Bar />}
    </button>
  );
}

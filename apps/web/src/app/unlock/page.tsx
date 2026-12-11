import { Suspense } from "react";
import { LogoMark } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";

/** Shown instead of any page until the visitor enters the shared demo passcode (DEMO_PASSCODE, see proxy.ts). */
export default function UnlockPage({ searchParams }: PageProps<"/unlock">) {
  return (
    <div className="bg-aurora flex min-h-dvh items-center justify-center p-6">
      <form
        method="post"
        action="/api/unlock"
        className="flex w-full max-w-sm flex-col gap-4 rounded-2xl border border-line bg-surface-2 p-6 shadow-panel"
      >
        <LogoMark className="size-10" />
        <div>
          <h1 className="text-lg font-semibold text-fg">MetaMate demo</h1>
          <p className="text-sm text-muted">Enter the passcode your team shared with you.</p>
        </div>
        <Suspense>
          {searchParams.then((q) => (
            <>
              <input type="hidden" name="next" value={typeof q.next === "string" ? q.next : "/"} />
              {q.wrong && <p className="text-sm text-danger">That passcode didn&apos;t match. Try again.</p>}
            </>
          ))}
        </Suspense>
        <label className="text-xs text-subtle">
          Passcode
          <input
            name="passcode"
            type="password"
            required
            autoFocus
            autoComplete="current-password"
            className="mt-1 h-11 w-full rounded-xl border border-line-strong bg-canvas px-3 text-fg focus:border-brand focus:outline-none"
          />
        </label>
        <Button type="submit" size="lg" className="w-full">
          Continue
        </Button>
      </form>
    </div>
  );
}

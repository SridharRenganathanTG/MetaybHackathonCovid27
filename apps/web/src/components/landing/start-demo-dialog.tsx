"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { rememberProspect, saveProspect } from "@/lib/demo/prospect";
import { handOffSignIn } from "@/lib/demo/sign-in-handoff";
import { nameFromUrl, normalizeUrl } from "@/lib/demo/url";

/**
 * "Start a demo": asks who you are and which product, then opens the demo room straight away
 * (no separate URL screen). Details stay in this browser and feed the brief and the report.
 */
export function StartDemoButton({
  children,
  className,
  size,
  variant,
}: {
  children: ReactNode;
  className?: string;
  size?: "sm" | "md" | "lg";
  variant?: "primary" | "secondary";
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size={size} variant={variant} className={className} onClick={() => setOpen(true)}>
        {children}
      </Button>
      {open && <StartDemoDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function StartDemoDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [form, setForm] = useState({ name: "", email: "", company: "", url: "" });
  const [error, setError] = useState<string | null>(null);
  // Step 1: how they want the demo. Step 2: their details.
  const [kind, setKind] = useState<"metamate" | "specialist" | null>(null);
  // A demo account for products behind a login. Handed to the call page in this tab only.
  const [needsLogin, setNeedsLogin] = useState(false);
  const [account, setAccount] = useState({ username: "", password: "" });

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const url = normalizeUrl(form.url);
    if (!url) return setError("Enter your product's website, like https://your-product.com");
    const details = { name: form.name.trim(), email: form.email.trim(), company: form.company.trim(), url };
    if (kind === "specialist") {
      // With a specialist: pick a time when someone is free (their details carry over).
      rememberProspect(details);
      window.location.assign("/demo/schedule?mode=assisted");
      return;
    }
    if (needsLogin && (!account.username.trim() || !account.password)) {
      return setError("Enter the demo account's username and password, or untick the login option.");
    }
    const id = Date.now().toString(36);
    saveProspect(id, details);
    if (needsLogin) handOffSignIn(id, { username: account.username.trim(), password: account.password });
    // A full page load (not a client-side push), so the open dialog can't leave the next page blocked.
    window.location.assign(
      `/demo/${id}?url=${encodeURIComponent(url)}&name=${encodeURIComponent(nameFromUrl(url))}&ready=1`,
    );
  }

  const input =
    "mt-1 h-11 w-full rounded-xl border border-line-strong bg-canvas px-3 text-fg placeholder:text-subtle focus:border-brand focus:outline-none";

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      onClick={(e) => e.target === dialog.current && dialog.current?.close()}
      // Centring and corners are inline so they hold even before the stylesheet catches up with this new file.
      style={{
        position: "fixed",
        inset: 0,
        margin: "auto",
        height: "fit-content",
        width: "min(32rem, calc(100vw - 2rem))",
        borderRadius: 24,
      }}
      className="mm-dialog overflow-hidden border border-line bg-canvas p-0 text-left text-fg shadow-panel"
    >
      <form onSubmit={submit} className="flex flex-col gap-4 p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold">
              {kind === null
                ? "How would you like your demo?"
                : kind === "metamate"
                  ? "Start your live demo"
                  : "Book a demo with a specialist"}
            </h2>
            <p className="mt-1 text-sm text-muted">
              {kind === null
                ? "Either way, MetaMate runs the walkthrough."
                : kind === "metamate"
                  ? "MetaMate will walk you through the product and answer as you go."
                  : "Next, pick a time when someone from our team is free."}
            </p>
          </div>
          <button
            type="button"
            onClick={() => dialog.current?.close()}
            className="cursor-pointer rounded-lg px-2 text-xl leading-none text-subtle hover:text-fg"
            aria-label="Close"
          >
            ×
          </button>
        </div>

        {kind === null ? (
          <div className="grid gap-3">
            {(
              [
                [
                  "metamate",
                  "MetaMate demo, now",
                  "A live, guided walkthrough that starts right away. Bring in a person any time.",
                ],
                [
                  "specialist",
                  "With a specialist",
                  "Book a time when someone from our team can join the call with MetaMate.",
                ],
              ] as const
            ).map(([value, title, text]) => (
              <button
                key={value}
                type="button"
                onClick={() => setKind(value)}
                className="cursor-pointer rounded-2xl border border-line bg-canvas p-4 text-left transition hover:border-brand hover:shadow-glow"
              >
                <div className="flex items-center justify-between font-semibold">
                  {title}
                  <span className="text-brand-light">→</span>
                </div>
                <div className="mt-0.5 text-sm text-muted">{text}</div>
              </button>
            ))}
          </div>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <label>
                <span className="text-xs text-subtle">Your name</span>
                <input
                  required
                  autoFocus
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className={input}
                />
              </label>
              <label>
                <span className="text-xs text-subtle">Work email</span>
                <input
                  required
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  className={input}
                />
              </label>
              <label className="sm:col-span-2">
                <span className="text-xs text-subtle">Company</span>
                <input
                  required
                  value={form.company}
                  onChange={(e) => setForm({ ...form, company: e.target.value })}
                  className={input}
                />
              </label>
              <label className="sm:col-span-2">
                <span className="flex items-center justify-between text-xs text-subtle">
                  Product website
                  <button
                    type="button"
                    onClick={() => setForm({ ...form, url: `${window.location.origin}/stockpilot/dashboard` })}
                    className="cursor-pointer font-medium text-brand-light hover:underline"
                  >
                    Try our sample app
                  </button>
                </span>
                <input
                  required
                  value={form.url}
                  placeholder="https://your-product.com"
                  onChange={(e) => {
                    setForm({ ...form, url: e.target.value });
                    setError(null);
                  }}
                  className={cn(input, error?.includes("website") && "border-danger")}
                />
              </label>
              {kind === "metamate" && (
                <label className="flex cursor-pointer items-center gap-2 text-sm text-muted sm:col-span-2">
                  <input
                    type="checkbox"
                    checked={needsLogin}
                    onChange={(e) => {
                      setNeedsLogin(e.target.checked);
                      setError(null);
                    }}
                    className="size-4 accent-[var(--color-brand)]"
                  />
                  This product needs a login
                </label>
              )}
              {kind === "metamate" && needsLogin && (
                <>
                  <label>
                    <span className="text-xs text-subtle">Demo username / email</span>
                    <input
                      required
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={200}
                      value={account.username}
                      onChange={(e) => {
                        setAccount({ ...account, username: e.target.value });
                        setError(null);
                      }}
                      className={input}
                    />
                  </label>
                  <label>
                    <span className="text-xs text-subtle">Demo password</span>
                    <input
                      required
                      type="password"
                      autoComplete="new-password"
                      maxLength={200}
                      value={account.password}
                      onChange={(e) => {
                        setAccount({ ...account, password: e.target.value });
                        setError(null);
                      }}
                      className={input}
                    />
                  </label>
                  <p className="-mt-1 text-xs text-subtle sm:col-span-2">
                    Use a demo account with sample data only. It&apos;s used for this session and never stored.
                  </p>
                </>
              )}
            </div>

            {error && <p className="-mt-2 text-sm text-danger">{error}</p>}

            <div className="flex items-center justify-between gap-3 pt-1">
              <button
                type="button"
                onClick={() => setKind(null)}
                className="cursor-pointer text-sm text-muted hover:text-fg"
              >
                ← Back
              </button>
              <Button type="submit" size="lg">
                {kind === "specialist" ? "Choose a time" : "Start demo"}
              </Button>
            </div>
          </>
        )}
      </form>
    </dialog>
  );
}

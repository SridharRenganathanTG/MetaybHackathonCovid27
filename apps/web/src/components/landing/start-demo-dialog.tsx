"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { LogoMark } from "@/components/brand/logo";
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
    "mt-2 h-12 w-full rounded-xl border border-line-strong bg-canvas px-4 text-base text-fg shadow-[inset_0_1px_2px_rgb(20_20_60/0.04)] placeholder:text-subtle focus:border-brand focus:ring-4 focus:ring-brand/10 focus:outline-none";
  const label = "text-sm font-medium text-fg";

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
        maxHeight: "calc(100dvh - 2rem)",
        width: kind === null ? "min(36rem, calc(100vw - 2rem))" : "min(42rem, calc(100vw - 2rem))",
        borderRadius: 32,
      }}
      // A frosted rim around the card, edged in the brand gradient
      className="mm-dialog overflow-auto border border-transparent bg-[linear-gradient(rgb(255_255_255/0.55),rgb(255_255_255/0.55))_padding-box,linear-gradient(135deg,rgb(30_196_242/0.45),rgb(255_255_255/0.7)_45%,rgb(166_62_224/0.45))_border-box] p-2 text-left text-fg shadow-[0_40px_90px_-30px_rgb(20_20_60/0.45)] backdrop-blur-xl"
    >
      <form
        onSubmit={submit}
        className="relative isolate overflow-hidden rounded-[26px] bg-canvas/95 px-6 pt-7 pb-6 sm:px-9 sm:pt-9 sm:pb-8"
      >
        {/* Faint mark behind the title */}
        <LogoMark className="pointer-events-none absolute top-2 left-1/2 -z-10 size-40 -translate-x-1/2 opacity-[0.07] blur-[2px]" />

        <button
          type="button"
          onClick={() => dialog.current?.close()}
          aria-label="Close"
          className={cn(
            "absolute top-5 right-5 flex size-10 cursor-pointer items-center justify-center rounded-full text-muted transition hover:bg-surface hover:text-fg",
            kind !== null && "border border-line bg-canvas shadow-sm",
          )}
        >
          <svg
            viewBox="0 0 24 24"
            className="size-5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>

        <div className={cn(kind === null ? "px-8 text-center" : "pr-12")}>
          <h2 className="font-display text-2xl font-semibold tracking-tight sm:text-[1.75rem]">
            {kind === null
              ? "How would you like your demo?"
              : kind === "metamate"
                ? "Start your live demo"
                : "Book a demo with a specialist"}
          </h2>
          <p className="mt-2 text-base text-muted">
            {kind === null
              ? "Either way, MetaMate runs the walkthrough."
              : kind === "metamate"
                ? "MetaMate will walk you through the product and answer as you go."
                : "Next, pick a time when someone from our team is free."}
          </p>
        </div>

        {kind === null ? (
          <div className="mt-7 grid gap-4">
            <Choice
              tone="ai"
              tag="Start instantly"
              title="MetaMate demo, now"
              text="A live, guided walkthrough that starts right away. Bring in a person any time."
              onClick={() => setKind("metamate")}
              icon={
                <>
                  <rect x="3" y="6" width="13" height="12" rx="3" />
                  <path d="M16 10.5l5-3v9l-5-3M10.5 8.5l-2.5 4h3l-2.5 4" />
                </>
              }
              tagIcon={<path d="M13 3L5 14h6l-1 7 8-11h-6l1-7z" />}
            />
            <Choice
              tone="human"
              tag="Schedule ahead"
              title="With a specialist"
              text="Book a time when someone from our team can join the call with MetaMate."
              onClick={() => setKind("specialist")}
              icon={
                <>
                  <path d="M14 20H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v3M3 9h16M8 2.5v3M14 2.5v3" />
                  <circle cx="17.5" cy="14.5" r="2" />
                  <path d="M13.5 21.5a4 4 0 0 1 8 0" />
                </>
              }
              tagIcon={
                <>
                  <rect x="4" y="5" width="16" height="15" rx="2.5" />
                  <path d="M4 10h16M9 3v4M15 3v4" />
                </>
              }
            />
          </div>
        ) : (
          <>
            <div className="mt-7 grid gap-x-5 gap-y-5 sm:grid-cols-2">
              <label>
                <span className={label}>Your name</span>
                <input
                  required
                  autoFocus
                  value={form.name}
                  placeholder="e.g. Arun Kumar"
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className={input}
                />
              </label>
              <label>
                <span className={label}>Work email</span>
                <input
                  required
                  type="email"
                  value={form.email}
                  placeholder="e.g. arun@company.com"
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  className={input}
                />
              </label>
              <label className="sm:col-span-2">
                <span className={label}>Company</span>
                <input
                  required
                  value={form.company}
                  placeholder="e.g. Kaveri Retail"
                  onChange={(e) => setForm({ ...form, company: e.target.value })}
                  className={input}
                />
              </label>
              <label className="sm:col-span-2">
                <span className={cn(label, "flex items-center justify-between")}>
                  Product website
                  <button
                    type="button"
                    onClick={() => {
                      setForm({ ...form, url: `${window.location.origin}/stockpilot/dashboard` });
                      setError(null);
                    }}
                    className="cursor-pointer font-medium text-purple hover:underline"
                  >
                    Try our sample app
                  </button>
                </span>
                <span className="relative block">
                  <svg
                    viewBox="0 0 24 24"
                    className="pointer-events-none absolute top-1/2 left-4 mt-1 size-5 -translate-y-1/2 text-subtle"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="9" />
                    <path d="M3 12h18M12 3c2.5 2.7 3.5 5.7 3.5 9s-1 6.3-3.5 9c-2.5-2.7-3.5-5.7-3.5-9s1-6.3 3.5-9z" />
                  </svg>
                  <input
                    required
                    value={form.url}
                    placeholder="https://your-product.com"
                    onChange={(e) => {
                      setForm({ ...form, url: e.target.value });
                      setError(null);
                    }}
                    className={cn(input, "pl-12", error?.includes("website") && "border-danger")}
                  />
                </span>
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
                    <span className={label}>Demo username / email</span>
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
                    <span className={label}>Demo password</span>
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

            {error && <p className="mt-2 text-sm text-danger">{error}</p>}

            <div className="mt-8 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setKind(null)}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-1 py-2 text-base text-muted hover:text-fg"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="size-5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M19 12H5M11 6l-6 6 6 6" />
                </svg>
                Back
              </button>
              <button
                type="submit"
                className="flex h-12 cursor-pointer items-center gap-2 rounded-xl bg-[linear-gradient(90deg,#1ec4f2,#5a6cf2_55%,#a63ee0)] px-6 text-base font-semibold text-white shadow-[0_12px_28px_-10px_rgb(90_108_242/0.7)] transition hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
              >
                {kind === "specialist" ? "Choose a time" : "Start demo"}
                <svg
                  viewBox="0 0 24 24"
                  className="size-5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M5 12h14M13 6l6 6-6 6" />
                </svg>
              </button>
            </div>
          </>
        )}
      </form>
    </dialog>
  );
}

/** One way to have the demo, as a big tappable card. */
function Choice({
  tone,
  tag,
  tagIcon,
  title,
  text,
  icon,
  onClick,
}: {
  tone: "ai" | "human";
  tag: string;
  tagIcon: ReactNode;
  title: string;
  text: string;
  icon: ReactNode;
  onClick: () => void;
}) {
  const ai = tone === "ai";
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "group flex w-full cursor-pointer items-center gap-5 rounded-[22px] border p-5 text-left shadow-[0_8px_24px_-14px_rgb(20_20_60/0.25)] transition hover:-translate-y-0.5 hover:shadow-[0_16px_34px_-14px_rgb(90_108_242/0.45)] focus-visible:outline-2 focus-visible:outline-brand sm:p-6",
        ai
          ? "border-cyan/25 bg-[linear-gradient(120deg,#fff_30%,rgb(30_196_242/0.08))] hover:border-cyan/60"
          : "border-purple/25 bg-[linear-gradient(120deg,#fff_30%,rgb(166_62_224/0.08))] hover:border-purple/60",
      )}
    >
      <svg
        viewBox="0 0 24 24"
        className="size-12 shrink-0"
        fill="none"
        stroke={`url(#mm-ic-${tone})`}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`mm-ic-${tone}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor={ai ? "#a63ee0" : "#7c3aed"} />
            <stop offset="1" stopColor="#1ec4f2" />
          </linearGradient>
        </defs>
        {icon}
      </svg>
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold tracking-wide uppercase",
            ai ? "bg-cyan/12 text-[#0b7fa6]" : "bg-purple/10 text-[#7c3aed]",
          )}
        >
          <svg
            viewBox="0 0 24 24"
            className="size-3.5"
            fill={ai ? "currentColor" : "none"}
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            {tagIcon}
          </svg>
          {tag}
        </span>
        <span className="mt-2 block text-lg font-semibold text-fg">{title}</span>
        <span className="mt-1 block text-[15px] leading-6 text-muted">{text}</span>
      </span>
      <svg
        viewBox="0 0 24 24"
        className={cn("size-6 shrink-0 transition group-hover:translate-x-1", ai ? "text-brand" : "text-purple")}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M5 12h14M13 6l6 6-6 6" />
      </svg>
    </button>
  );
}

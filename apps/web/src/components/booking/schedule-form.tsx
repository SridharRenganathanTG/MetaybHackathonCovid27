"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Logo } from "@/components/brand/logo";
import { ButtonLink } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { lastProspect } from "@/lib/demo/prospect";
import { roster } from "@/lib/demo/scheduling";
import { departmentLabel, departments, type Department } from "@/lib/demo/types";

type Slot = { start: number; status: "free" | "booked" | "busy"; free: string[] | null; taken: number };

/** Book a demo for later: just MetaMate, or MetaMate plus a specialist whose calendar is free. */
export function ScheduleForm() {
  const router = useRouter();
  // Scheduling is only for demos with a specialist; a MetaMate-only demo starts right away instead.
  const mode = "assisted" as const;
  const [department, setDepartment] = useState<Department>("sales");
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const [start, setStart] = useState<number | null>(null);
  const [form, setForm] = useState({ name: "", email: "", company: "", productUrl: "", goal: "" });
  // Already gave their details (start-demo popup or an earlier demo)? Don't ask again.
  const [known, setKnown] = useState(false);
  useEffect(() => {
    const p = lastProspect();
    if (!p?.name || !p.email) return;
    // No website yet: show the form so they can add it (it's required)
    if (!p.url) return setForm((f) => ({ ...f, name: p.name, email: p.email, company: p.company }));
    setForm((f) => ({ ...f, name: p.name, email: p.email, company: p.company, productUrl: p.url ?? f.productUrl }));
    setKnown(true);
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Every slot with its status; with a specialist, "free" means someone from that team is free.
  useEffect(() => {
    setSlots(null);
    setStart(null);
    const q = mode === "assisted" ? `?department=${department}` : "";
    fetch(`/api/bookings${q}`)
      .then((r) => r.json())
      .then((s: Slot[]) => setSlots(s))
      .catch(() => setSlots([]));
  }, [mode, department]);

  const days = useMemo(() => {
    const map = new Map<string, Slot[]>();
    for (const s of slots ?? []) {
      const key = new Date(s.start).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
      map.set(key, [...(map.get(key) ?? []), s]);
    }
    return [...map.entries()];
  }, [slots]);
  const shownDay = day && days.some(([d]) => d === day) ? day : days[0]?.[0];
  const chosen = slots?.find((s) => s.start === start);

  async function book(e: React.FormEvent) {
    e.preventDefault();
    if (!start) return setError("Pick a time.");
    if (!form.productUrl.trim()) {
      setKnown(false);
      return setError("Enter your product's website, like https://your-product.com");
    }
    setBusy(true);
    setError(null);
    const res = await fetch("/api/bookings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...form, mode, department: mode === "assisted" ? department : undefined, start }),
    }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as { id?: string; error?: string } | null;
    if (!res?.ok || !body?.id) {
      setBusy(false);
      return setError(body?.error ?? "Couldn't book that. Try again.");
    }
    router.push(`/demo/booked/${body.id}`);
  }

  const input =
    "mt-1.5 h-12 w-full rounded-xl border border-line-strong bg-canvas px-4 text-fg placeholder:text-subtle focus:border-brand focus:ring-4 focus:ring-brand/10 focus:outline-none";
  const team = roster.filter((t) => t.department === department);
  const when = chosen
    ? `${new Date(chosen.start).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })} at ${new Date(chosen.start).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }).toUpperCase()} (IST)`
    : "pick a time";

  return (
    <div className="mx-auto max-w-4xl px-6 py-8 sm:py-10">
      <header className="flex items-center justify-between gap-3">
        <Logo />
        <nav className="flex items-center gap-2">
          <ButtonLink
            href="/demo/scheduled"
            variant="secondary"
            className="rounded-xl border-brand/20 bg-[linear-gradient(135deg,rgb(var(--mm-c1-rgb)/0.08),rgb(var(--mm-c3-rgb)/0.08))] font-medium"
          >
            Scheduled demos
          </ButtonLink>
          <span className="hidden sm:block">
            <ButtonLink href="/demo/new" variant="ghost">
              Start now instead
            </ButtonLink>
          </span>
        </nav>
      </header>

      <h1 className="mt-10 text-4xl leading-tight font-semibold tracking-tight sm:text-5xl">
        Book a demo with a specialist
      </h1>
      <p className="mt-3 max-w-[64ch] text-lg leading-8 text-muted">
        Pick a time when someone from our team is free. MetaMate runs the walkthrough and they join the same call.
      </p>

      <form onSubmit={book} className="mt-8 flex flex-col gap-6">
        {/* Who should join: the field opens the full list; the chips switch teams directly */}
        <div>
          <span className="text-sm font-medium text-muted">Who should join?</span>
          <div className="relative mt-2 flex h-14 items-center gap-3 rounded-2xl border border-line-strong bg-canvas/90 pr-4 pl-5 shadow-sm focus-within:border-brand focus-within:ring-4 focus-within:ring-brand/10">
            <select
              value={department}
              onChange={(e) => setDepartment(e.target.value as Department)}
              aria-label="Who should join?"
              className="absolute inset-0 cursor-pointer appearance-none opacity-0"
            >
              {departments.map((d) => (
                <option key={d} value={d}>
                  {departmentLabel[d]}
                </option>
              ))}
            </select>
            <span className="pointer-events-none flex-1 text-lg font-medium">{departmentLabel[department]}</span>
            <span className="pointer-events-none hidden -space-x-2 sm:flex">
              {team.map((t, i) => (
                <span
                  key={t.id}
                  title={t.name}
                  className="flex size-8 items-center justify-center rounded-full text-[11px] font-semibold text-white ring-2 ring-canvas"
                  style={{ background: ["var(--mm-c2)", "var(--mm-c3)", "var(--mm-c1)", "#7c3aed"][i % 4] }}
                >
                  {t.name.slice(0, 2).toUpperCase()}
                </span>
              ))}
            </span>
            <span className="relative hidden gap-1.5 md:flex">
              {departments.map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDepartment(d)}
                  className={cn(
                    "cursor-pointer rounded-full px-3 py-1 text-sm transition",
                    d === department
                      ? "bg-brand-soft font-medium text-brand-light"
                      : "bg-surface text-muted hover:text-fg",
                  )}
                >
                  {departmentLabel[d]}
                </button>
              ))}
            </span>
            <svg
              viewBox="0 0 24 24"
              className="pointer-events-none size-5 text-muted"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M6 9l6 6 6-6" />
            </svg>
          </div>
        </div>

        {/* When */}
        <section className="rounded-[28px] border border-transparent bg-[linear-gradient(135deg,rgb(255_255_255/0.95),rgb(246_243_255/0.95))_padding-box,linear-gradient(135deg,rgb(var(--mm-c1-rgb)/0.55),rgb(var(--mm-c3-rgb)/0.5))_border-box] p-5 shadow-panel sm:p-7">
          <h2 className="flex items-center gap-2.5 text-lg font-semibold">
            <svg
              viewBox="0 0 24 24"
              className="size-5 text-muted"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="9" />
              <path d="M12 7v5l3 2" />
            </svg>
            Pick a time (India time, 30 min)
          </h2>
          {slots === null ? (
            <div className="mt-5 grid grid-cols-3 gap-3 sm:grid-cols-5">
              {Array.from({ length: 10 }, (_, i) => (
                <div key={i} className="h-12 animate-pulse rounded-xl bg-surface-3" />
              ))}
            </div>
          ) : days.length === 0 ? (
            <p className="mt-4 text-muted">No free times this week. Try another team, or start with MetaMate now.</p>
          ) : (
            <>
              <div className="-mx-1 mt-5 flex gap-2.5 overflow-x-auto px-1 pt-1.5 pb-2">
                {days.map(([d]) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDay(d)}
                    className={cn(
                      "relative shrink-0 cursor-pointer rounded-xl border px-4 py-2.5 text-base transition",
                      d === shownDay
                        ? "border-transparent bg-[linear-gradient(#fff,#fff)_padding-box,linear-gradient(135deg,var(--mm-c1),var(--mm-c3))_border-box] font-medium text-brand-light shadow-[0_6px_18px_-8px_rgb(var(--mm-c2-rgb)/0.6)]"
                        : "border-line bg-canvas text-fg hover:border-brand/50",
                    )}
                    style={
                      d === shownDay
                        ? {
                            border: "2px solid transparent",
                            background:
                              "linear-gradient(#fff,#fff) padding-box, linear-gradient(135deg,var(--mm-c1),var(--mm-c3)) border-box",
                          }
                        : undefined
                    }
                  >
                    {d}
                    {d === shownDay && (
                      <span className="absolute -top-1 -right-1 size-2.5 rounded-full bg-brand ring-2 ring-canvas" />
                    )}
                  </button>
                ))}
              </div>
              <div className="mt-4 grid grid-cols-3 gap-3 sm:grid-cols-5">
                {days
                  .find(([d]) => d === shownDay)?.[1]
                  .map((s) => (
                    <button
                      key={s.start}
                      type="button"
                      disabled={s.status !== "free"}
                      onClick={() => setStart(s.start)}
                      title={
                        s.status === "booked"
                          ? "Already booked"
                          : s.status === "busy"
                            ? "Nobody from this team is free"
                            : s.free
                              ? `Free: ${s.free.join(", ")}`
                              : undefined
                      }
                      className={cn(
                        "flex min-h-12 cursor-pointer flex-col items-center justify-center rounded-xl border py-2 text-base transition disabled:cursor-not-allowed",
                        s.start === start
                          ? "border-purple bg-purple/10 font-medium text-[#7c3aed] ring-4 ring-purple/10"
                          : s.status === "booked"
                            ? "border-dashed border-line-strong bg-surface text-subtle"
                            : s.status === "busy"
                              ? "border-danger/25 bg-danger/5 text-danger/60 line-through"
                              : "border-line bg-canvas hover:border-purple/50 hover:shadow-sm",
                      )}
                    >
                      {new Date(s.start).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}
                      {s.status === "booked" && <span className="text-[10px] leading-3">Booked</span>}
                      {s.status === "free" && s.taken > 0 && (
                        <span className="text-[10px] leading-3 text-subtle">
                          {s.taken} booked · {s.free?.length ?? 0} free
                        </span>
                      )}
                    </button>
                  ))}
              </div>
              <div className="mt-5 flex flex-wrap gap-5 text-sm text-muted">
                <span className="flex items-center gap-2">
                  <span className="size-4 rounded-full border-2 border-purple/60 bg-purple/10" /> Available
                </span>
                <span className="flex items-center gap-2">
                  <span className="size-4 rounded-full border-2 border-dashed border-line-strong bg-surface" /> Booked
                </span>
                <span className="flex items-center gap-2">
                  <span className="size-4 rounded-full border-2 border-danger/40 bg-danger/5" /> Team busy
                </span>
              </div>
              <p className="mt-4 text-sm text-subtle">
                {chosen?.free
                  ? `Free at that time: ${chosen.free.join(", ")}. We'll assign one of them.`
                  : `Pick a time when someone from ${departmentLabel[department]} is free (simulated team calendars).`}
              </p>
            </>
          )}
        </section>

        {/* Who is booking */}
        {known ? (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-canvas/90 px-5 py-4">
            <div className="min-w-0 text-sm">
              <div className="font-medium text-fg">
                {form.name}
                {form.company ? `, ${form.company}` : ""}
              </div>
              <div className="truncate text-muted">
                {form.email}
                {form.productUrl ? ` · ${form.productUrl}` : ""}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setKnown(false)}
              className="shrink-0 cursor-pointer text-sm font-medium text-brand-light hover:underline"
            >
              Change
            </button>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            <label>
              <span className="text-sm font-medium">Your name</span>
              <input
                required
                value={form.name}
                placeholder="e.g. Arun Kumar"
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className={input}
              />
            </label>
            <label>
              <span className="text-sm font-medium">Work email</span>
              <input
                required
                type="email"
                value={form.email}
                placeholder="e.g. arun@company.com"
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                className={input}
              />
            </label>
            <label>
              <span className="text-sm font-medium">Company</span>
              <input
                value={form.company}
                placeholder="e.g. Kaveri Retail"
                onChange={(e) => setForm({ ...form, company: e.target.value })}
                className={input}
              />
            </label>
            <label>
              <span className="text-sm font-medium">Product website</span>
              <input
                required
                value={form.productUrl}
                placeholder="https://your-product.com"
                onChange={(e) => setForm({ ...form, productUrl: e.target.value })}
                className={input}
              />
            </label>
          </div>
        )}
        <label>
          <span className="text-sm font-medium">What do you most want to see? (optional)</span>
          <input
            value={form.goal}
            placeholder="e.g. Enterprise pricing for 200 stores"
            onChange={(e) => setForm({ ...form, goal: e.target.value })}
            className={input}
          />
        </label>

        {error && <p className="text-sm text-danger">{error}</p>}

        <div className="mt-2 grid items-start gap-6 md:grid-cols-[1fr_20rem]">
          <div>
            <button
              type="submit"
              disabled={busy || !start}
              className="flex h-14 cursor-pointer items-center gap-2.5 rounded-2xl bg-[linear-gradient(90deg,var(--mm-c1),var(--mm-c2)_55%,var(--mm-c3))] px-8 text-lg font-semibold text-white shadow-[0_14px_30px_-12px_rgb(var(--mm-c2-rgb)/0.75)] transition hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? "Booking…" : "Confirm booking"}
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
            <p className="mt-4 text-[15px] leading-7 text-muted">
              <span className="font-semibold text-fg">Booking for: </span>
              {form.name ? form.name : "You"} and a {departmentLabel[department]} specialist
              <span className="mx-2 text-subtle">•</span>30 mins<span className="mx-2 text-subtle">•</span>
              {when}
            </p>
          </div>
          <aside className="rounded-2xl border border-line bg-canvas/80 p-5 backdrop-blur">
            <h3 className="font-semibold">How it works</h3>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-[15px] text-muted marker:text-subtle">
              <li>MetaMate starts the walkthrough.</li>
              <li>Your specialist joins the same call.</li>
              <li>Ask anything, live.</li>
            </ol>
          </aside>
        </div>
      </form>
    </div>
  );
}

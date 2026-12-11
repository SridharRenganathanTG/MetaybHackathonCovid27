"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Logo } from "@/components/brand/logo";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { lastProspect } from "@/lib/demo/prospect";
import { departmentLabel, departments, type Department } from "@/lib/demo/types";

type Slot = { start: number; status: "free" | "booked" | "busy"; free: string[] | null; taken: number };

/** Book a demo for later: just MetaMate, or MetaMate plus a specialist whose calendar is free. */
export function ScheduleForm() {
  const router = useRouter();
  const [mode, setMode] = useState<"solo" | "assisted">("assisted");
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
    "mt-1 h-11 w-full rounded-xl border border-line-strong bg-canvas px-3 text-fg placeholder:text-subtle focus:border-brand focus:outline-none";

  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <div className="flex items-center justify-between">
        <Logo />
        <div className="flex gap-2">
          <ButtonLink href="/demo/scheduled" variant="secondary">
            Scheduled demos
          </ButtonLink>
          <ButtonLink href="/demo/new" variant="ghost">
            Start now instead
          </ButtonLink>
        </div>
      </div>
      <h1 className="mt-8 text-3xl font-semibold tracking-tight">Schedule a demo</h1>
      <p className="mt-1 text-muted">
        Pick a time. MetaMate runs the walkthrough; add a specialist if you want one there.
      </p>

      <form onSubmit={book} className="mt-6 flex flex-col gap-5">
        {/* How */}
        <div className="grid gap-3 sm:grid-cols-2">
          {(
            [
              ["solo", "Just MetaMate", "A guided walkthrough at any time that suits you."],
              ["assisted", "MetaMate + a specialist", "Someone from our team joins and steps in when needed."],
            ] as const
          ).map(([value, title, text]) => (
            <button
              key={value}
              type="button"
              onClick={() => setMode(value)}
              className={cn(
                "cursor-pointer rounded-2xl border bg-canvas p-4 text-left transition",
                mode === value ? "border-brand shadow-glow" : "border-line hover:border-line-strong",
              )}
            >
              <div className="font-semibold">{title}</div>
              <div className="mt-0.5 text-sm text-muted">{text}</div>
            </button>
          ))}
        </div>

        {mode === "assisted" && (
          <label>
            <span className="text-xs text-subtle">Who should join?</span>
            <select value={department} onChange={(e) => setDepartment(e.target.value as Department)} className={input}>
              {departments.map((d) => (
                <option key={d} value={d}>
                  {departmentLabel[d]}
                </option>
              ))}
            </select>
          </label>
        )}

        {/* When */}
        <Card className="p-5">
          <div className="text-sm font-semibold">Pick a time (India time, 30 min)</div>
          {slots === null ? (
            <div className="mt-3 grid grid-cols-4 gap-2">
              {Array.from({ length: 8 }, (_, i) => (
                <div key={i} className="h-9 animate-pulse rounded-lg bg-surface-3" />
              ))}
            </div>
          ) : days.length === 0 ? (
            <p className="mt-3 text-sm text-muted">No free times this week. Try another team, or just MetaMate.</p>
          ) : (
            <>
              <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
                {days.map(([d]) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDay(d)}
                    className={cn(
                      "shrink-0 cursor-pointer rounded-lg border px-3 py-1.5 text-sm",
                      d === shownDay ? "border-brand bg-brand-soft text-brand-light" : "border-line text-muted",
                    )}
                  >
                    {d}
                  </button>
                ))}
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5">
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
                        "flex cursor-pointer flex-col items-center rounded-lg border py-1.5 text-sm transition disabled:cursor-not-allowed",
                        s.start === start
                          ? "bg-brand-gradient border-transparent text-white"
                          : s.status === "booked"
                            ? "border-human/30 bg-human-soft text-human"
                            : s.status === "busy"
                              ? "border-line bg-surface-2 text-subtle line-through"
                              : "border-line bg-canvas hover:border-brand",
                      )}
                    >
                      {new Date(s.start).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}
                      {s.status === "booked" && <span className="text-[10px] leading-3 no-underline">Booked</span>}
                      {s.status === "free" && s.taken > 0 && (
                        <span
                          className={cn("text-[10px] leading-3", s.start === start ? "text-white/80" : "text-human")}
                        >
                          {s.taken} booked · {s.free?.length ?? 0} free
                        </span>
                      )}
                    </button>
                  ))}
              </div>
              <div className="mt-3 flex flex-wrap gap-4 text-xs text-muted">
                <span className="flex items-center gap-1.5">
                  <span className="size-3 rounded border border-line bg-canvas" /> Available
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="size-3 rounded border border-human/30 bg-human-soft" /> Booked
                </span>
                {mode === "assisted" && (
                  <span className="flex items-center gap-1.5">
                    <span className="size-3 rounded border border-line bg-surface-2" /> Team busy
                  </span>
                )}
              </div>
              {mode === "assisted" && (
                <p className="mt-3 text-xs text-subtle">
                  {chosen?.free
                    ? `Free at that time: ${chosen.free.join(", ")}. We'll assign one of them.`
                    : `Pick a time when someone from ${departmentLabel[department]} is free (simulated team calendars).`}
                </p>
              )}
            </>
          )}
        </Card>

        {/* Who */}
        {known && (
          <Card className="flex items-center justify-between gap-3 p-4">
            <div className="min-w-0 text-sm">
              <div className="font-medium text-fg">
                Booking for {form.name}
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
          </Card>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          {!known && (
            <>
              <label>
                <span className="text-xs text-subtle">Your name</span>
                <input
                  required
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
              <label>
                <span className="text-xs text-subtle">Company</span>
                <input
                  value={form.company}
                  onChange={(e) => setForm({ ...form, company: e.target.value })}
                  className={input}
                />
              </label>
              <label>
                <span className="text-xs text-subtle">Product website</span>
                <input
                  value={form.productUrl}
                  placeholder="https://your-product.com"
                  onChange={(e) => setForm({ ...form, productUrl: e.target.value })}
                  className={input}
                />
              </label>
            </>
          )}
          <label className="sm:col-span-2">
            <span className="text-xs text-subtle">What do you most want to see? (optional)</span>
            <input
              value={form.goal}
              placeholder="e.g. Enterprise pricing for 200 stores"
              onChange={(e) => setForm({ ...form, goal: e.target.value })}
              className={input}
            />
          </label>
        </div>

        {error && <p className="text-sm text-danger">{error}</p>}
        <Button type="submit" size="lg" className="h-12 self-start px-8" disabled={busy || !start}>
          {busy ? "Booking…" : "Book the demo"}
        </Button>
      </form>
    </div>
  );
}

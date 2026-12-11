// Small dependency-free charts for the admin dashboard: plain SVG/CSS, server-rendered, hover via <title>.
import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/cn";

/** Categorical order (validated for colour-blind separation): brand, orange, cyan, purple, then grey "Other". */
export const SERIES = ["#5a6cf2", "#d9531e", "#1ea7d4", "#a63ee0", "#9aa1bd"];

const IST = 5.5 * 3600_000;
/** IST calendar day of a timestamp, YYYY-MM-DD. */
export const istDay = (t: number) => new Date(t + IST).toISOString().slice(0, 10);
/** The last n IST days, oldest first. */
export const lastDays = (n: number, now = Date.now()) =>
  Array.from({ length: n }, (_, i) => istDay(now - (n - 1 - i) * 86400_000));
/** How many timestamps fall on each of the given days. */
export function perDay(days: string[], times: (string | null | undefined)[]) {
  const counts = new Map(days.map((d) => [d, 0]));
  for (const t of times) {
    const d = t && istDay(Date.parse(t));
    if (d && counts.has(d)) counts.set(d, counts.get(d)! + 1);
  }
  return days.map((d) => counts.get(d)!);
}
/** Count by key, biggest first; anything past `top` folds into "Other". */
export function tally(keys: (string | null | undefined)[], top = 6) {
  const m = new Map<string, number>();
  for (const k of keys) m.set(k || "Unknown", (m.get(k || "Unknown") ?? 0) + 1);
  const all = [...m].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }));
  if (all.length <= top) return all;
  const rest = all.slice(top - 1).reduce((s, x) => s + x.value, 0);
  return [...all.slice(0, top - 1), { label: "Other", value: rest }];
}
/** Stagger index for the entrance animations (see .mm-in etc. in globals.css). */
const nth = (i: number) => ({ "--i": i }) as CSSProperties;

const shortDay = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

export function Panel({ title, note, children, className, i = 0 }: { title: string; note?: string; children: ReactNode; className?: string; i?: number }) {
  return (
    <section
      style={nth(i)}
      className={cn(
        "mm-in flex flex-col gap-4 rounded-2xl border border-line bg-canvas p-5 shadow-panel transition-[border-color,box-shadow] duration-300 hover:border-brand/40 hover:shadow-glow",
        className,
      )}
    >
      <header className="flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-semibold text-fg">{title}</h2>
        {note && <span className="text-xs text-subtle">{note}</span>}
      </header>
      {children}
    </section>
  );
}

/** Headline number with a trend line underneath and a change-vs-last-week chip. */
export function Kpi({ label, value, note, series, delta, i = 0 }: { label: string; value: string; note?: string; series?: number[]; delta?: number | null; i?: number }) {
  return (
    <div
      style={nth(i)}
      className="mm-in flex flex-col gap-1 rounded-2xl border border-line bg-canvas p-4 shadow-panel transition-[border-color,box-shadow] duration-300 hover:border-brand/40 hover:shadow-glow"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-subtle">{label}</p>
        {delta != null && (
          <span
            className={cn(
              "rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums",
              delta < 0 && "mm-shake", // falling: worth a look
              delta > 0 ? "bg-success/10 text-success" : delta < 0 ? "bg-danger/10 text-danger" : "bg-surface-2 text-muted",
            )}
            title="Last 7 days vs the 7 before"
          >
            {delta > 0 ? "▲" : delta < 0 ? "▼" : "■"} {Math.abs(Math.round(delta))}%
          </span>
        )}
      </div>
      <p className="font-display text-3xl font-semibold text-fg tabular-nums">
        {/^\d+$/.test(value) ? (
          <>
            <span aria-hidden className="mm-count" style={{ "--n": Number(value) } as CSSProperties} />
            <span className="sr-only">{value}</span>
          </>
        ) : (
          value
        )}
      </p>
      {note && <p className="text-xs text-subtle">{note}</p>}
      {series && <Sparkline values={series} />}
    </div>
  );
}

/** % change of the last 7 values vs the 7 before; null when there is nothing to compare against. */
export function weekDelta(series: number[]) {
  const sum = (a: number[]) => a.reduce((s, x) => s + x, 0);
  const now = sum(series.slice(-7));
  const before = sum(series.slice(-14, -7));
  return before ? ((now - before) / before) * 100 : now ? 100 : null;
}

export function Sparkline({ values, color = SERIES[0] }: { values: number[]; color?: string }) {
  const w = 160, h = 36, max = Math.max(1, ...values);
  const pts = values.map((v, i) => [(i / Math.max(1, values.length - 1)) * w, h - 2 - (v / max) * (h - 4)]);
  const line = pts.map((p) => p.join(",")).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="mm-wipe mt-1 h-9 w-full" preserveAspectRatio="none" aria-hidden="true">
      <polygon points={`0,${h} ${line} ${w},${h}`} fill={color} opacity={0.12} />
      <polyline points={line} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

/** Daily columns with a recessive grid; hover a column for its exact count. */
export function Columns({ days, values, color = SERIES[0], unit = "" }: { days: string[]; values: number[]; color?: string; unit?: string }) {
  const max = Math.max(1, ...values);
  const top = Math.ceil(max / 2) * 2 || 2;
  const total = values.reduce((s, x) => s + x, 0);
  return (
    <div className="flex flex-col gap-2">
      <div className="relative h-48">
        {[1, 0.5, 0].map((f) => (
          <div key={f} className="absolute inset-x-0 flex items-center gap-2" style={{ bottom: `${f * 100}%` }}>
            <span className="w-6 -translate-y-px text-right text-[10px] text-subtle tabular-nums">{Math.round(top * f)}</span>
            <span className="h-px flex-1 bg-line" />
          </div>
        ))}
        <div className="absolute inset-y-0 right-0 left-8 flex items-end gap-[2px]">
          {values.map((v, i) => (
            <div key={days[i]} className="group relative flex h-full flex-1 items-end">
              <div
                className="mm-grow-y w-full rounded-t-[4px] transition-opacity group-hover:opacity-70"
                style={{ height: `${(v / top) * 100}%`, background: color, minHeight: v ? 3 : 0, ...nth(i) }}
              />
              <span className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 rounded-md bg-fg px-2 py-1 text-[11px] whitespace-nowrap text-canvas group-hover:block">
                {shortDay(days[i]!)}: <b>{v}</b> {unit}
              </span>
            </div>
          ))}
        </div>
      </div>
      <div className="ml-8 flex justify-between text-[10px] text-subtle">
        <span>{shortDay(days[0]!)}</span>
        <span>{shortDay(days[Math.floor(days.length / 2)]!)}</span>
        <span>{shortDay(days.at(-1)!)}</span>
      </div>
      <p className="sr-only">{`${total} ${unit} over ${days.length} days`}</p>
    </div>
  );
}

/** Ranked horizontal bars with the value at the end: one series, one colour. */
export function BarList({ items, color = SERIES[0], empty = "No data yet." }: { items: { label: string; value: number }[]; color?: string; empty?: string }) {
  if (!items.length) return <p className="text-sm text-muted">{empty}</p>;
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul className="flex flex-col gap-2.5">
      {items.map((it, i) => (
        <li key={it.label} className="grid grid-cols-[minmax(0,9rem)_1fr_2.5rem] items-center gap-3 text-sm" title={`${it.label}: ${it.value}`}>
          <span className="truncate text-muted">{it.label}</span>
          <span className="h-2.5 rounded-full bg-surface-2">
            <span className="mm-grow-x block h-full rounded-full" style={{ width: `${(it.value / max) * 100}%`, background: color, ...nth(i) }} />
          </span>
          <span className="text-right font-medium text-fg tabular-nums">{it.value}</span>
        </li>
      ))}
    </ul>
  );
}

/** Ring of parts with a legend; slices separated by a 2px surface gap. */
export function Donut({ slices, center, sub }: { slices: { label: string; value: number; color: string }[]; center: string; sub?: string }) {
  const total = slices.reduce((s, x) => s + x.value, 0);
  const r = 15.915; // circumference 100
  let at = 0;
  return (
    <div className="flex items-center gap-5">
      <div className="relative size-36 shrink-0">
        <svg viewBox="0 0 42 42" className="size-full -rotate-90">
          <circle cx="21" cy="21" r={r} fill="none" stroke="var(--color-surface-2)" strokeWidth="6" />
          {total > 0 &&
            slices.map((s) => {
              const len = (s.value / total) * 100;
              const gap = slices.filter((x) => x.value).length > 1 ? 0.8 : 0;
              const el = s.value ? (
                <circle key={s.label} className="mm-dash" cx="21" cy="21" r={r} fill="none" stroke={s.color} strokeWidth="6"
                  strokeDasharray={`${Math.max(0, len - gap)} ${100 - Math.max(0, len - gap)}`} strokeDashoffset={-at}>
                  <title>{`${s.label}: ${s.value} (${Math.round(len)}%)`}</title>
                </circle>
              ) : null;
              at += len;
              return el;
            })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="font-display text-2xl font-semibold text-fg tabular-nums">{center}</span>
          {sub && <span className="text-[11px] text-subtle">{sub}</span>}
        </div>
      </div>
      <ul className="flex min-w-0 flex-col gap-1.5 text-sm">
        {slices.map((s) => (
          <li key={s.label} className="flex items-center gap-2">
            <span className="size-2.5 shrink-0 rounded-sm" style={{ background: s.color }} />
            <span className="truncate text-muted">{s.label}</span>
            <span className="ml-auto pl-2 font-medium text-fg tabular-nums">{s.value}</span>
            <span className="w-9 text-right text-xs text-subtle tabular-nums">{total ? Math.round((s.value / total) * 100) : 0}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Half-circle meter for a 0..1 share. */
export function Gauge({ value, label }: { value: number; label: string }) {
  const v = Math.min(1, Math.max(0, value));
  const arc = Math.PI * 40;
  return (
    <div className="flex flex-col items-center">
      <svg viewBox="0 0 100 56" className="w-48">
        <path d="M10 50 A40 40 0 0 1 90 50" fill="none" stroke="var(--color-surface-2)" strokeWidth="9" strokeLinecap="round" />
        <path className="mm-dash" d="M10 50 A40 40 0 0 1 90 50" fill="none" stroke={SERIES[0]} strokeWidth="9" strokeLinecap="round"
          strokeDasharray={`${v * arc} ${arc}`} />
        <text x="50" y="46" textAnchor="middle" className="fill-fg font-display text-[18px] font-semibold">{Math.round(v * 100)}%</text>
      </svg>
      <p className="-mt-1 text-xs text-subtle">{label}</p>
    </div>
  );
}

/** Stepped funnel: each bar is a share of the first step, with step-to-step conversion. */
export function Funnel({ steps }: { steps: { label: string; value: number }[] }) {
  const first = Math.max(1, steps[0]?.value ?? 1);
  return (
    <ol className="flex flex-col gap-2">
      {steps.map((s, i) => {
        const prev = steps[i - 1]?.value;
        return (
          <li key={s.label} className="flex flex-col gap-1">
            <div className="flex justify-between text-xs">
              <span className="font-medium text-fg">{s.label}</span>
              <span className="text-subtle tabular-nums">
                {s.value}
                {prev ? ` · ${Math.round((s.value / prev) * 100)}% of previous` : ""}
              </span>
            </div>
            <div className="h-7 rounded-lg bg-surface-2">
              <div
                className="mm-grow-x flex h-full items-center justify-end rounded-lg pr-2 text-[11px] font-semibold text-white"
                style={{ width: `${Math.max(4, (s.value / first) * 100)}%`, background: SERIES[0], opacity: 1 - i * 0.18, ...nth(i * 2) }}
              >
                {Math.round((s.value / first) * 100)}%
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Weekday x hour (IST) grid, one hue light-to-dark by count. */
export function Heatmap({ times }: { times: (string | null | undefined)[] }) {
  const grid = WEEKDAYS.map(() => Array<number>(24).fill(0));
  for (const t of times) {
    if (!t) continue;
    const d = new Date(Date.parse(t) + IST);
    grid[d.getUTCDay()]![d.getUTCHours()]!++;
  }
  const max = Math.max(1, ...grid.flat());
  return (
    <div className="overflow-x-auto">
      <div className="grid min-w-[560px] grid-cols-[2.25rem_repeat(24,1fr)] gap-[2px] text-[10px] text-subtle">
        <span />
        {Array.from({ length: 24 }, (_, h) => (
          <span key={h} className="text-center">{h % 3 === 0 ? h : ""}</span>
        ))}
        {grid.map((row, d) => (
          <div key={d} className="contents">
            <span className="pr-1 text-right leading-5">{WEEKDAYS[d]}</span>
            {row.map((v, h) => (
              <span
                key={h}
                className="mm-pop h-5 rounded-[3px]"
                style={{ ...nth(d * 24 + h), background: v ? `rgb(90 108 242 / ${0.15 + (v / max) * 0.85})` : "var(--color-surface-2)" }}
                title={`${WEEKDAYS[d]} ${h}:00–${h + 1}:00 IST: ${v}`}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

type Span = { start: string; end: string };
const SLOT = 30 * 60_000;
const DAY_START = 10; // working hours offered for calls, IST: 10:00 to 18:00
const SLOTS = 16;
const hhmm = (k: number) => `${DAY_START + Math.floor(k / 2)}:${k % 2 ? "30" : "00"}`;

/**
 * The team's week in 30-minute slots: free, busy on the team calendar, or booked through MetaMate.
 * busy = calendar busy times (null when the calendar couldn't be read: those slots show as unknown).
 */
export function AvailabilityGrid({ days, busy, booked, now }: { days: string[]; busy: Span[] | null; booked: (Span & { who: string })[]; now: number }) {
  const overlaps = (s: Span, a: number, b: number) => Date.parse(s.start) < b && Date.parse(s.end) > a;
  const tone = {
    free: "bg-success/20 hover:bg-success/40",
    busy: "bg-[repeating-linear-gradient(135deg,var(--color-surface-3)_0_4px,var(--color-line-strong)_4px_6px)]",
    booked: "bg-brand hover:bg-brand-hover",
    unknown: "bg-surface-2",
    past: "bg-surface opacity-50",
  };
  const label = { free: "Free", busy: "Busy on the team calendar", booked: "Booked", unknown: "Calendar not readable", past: "Past" };
  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto">
        <div className="grid min-w-[640px] grid-cols-[5.5rem_repeat(16,1fr)_3.5rem] gap-[3px] text-[10px] text-subtle">
          <span />
          {Array.from({ length: SLOTS }, (_, k) => (
            <span key={k} className="text-center">{k % 2 ? "" : hhmm(k)}</span>
          ))}
          <span className="text-right">Free</span>
          {days.map((d, r) => {
            const cells = Array.from({ length: SLOTS }, (_, k) => {
              const a = Date.parse(`${d}T${String(DAY_START + Math.floor(k / 2)).padStart(2, "0")}:${k % 2 ? "30" : "00"}:00+05:30`);
              const b = a + SLOT;
              const mine = booked.find((x) => overlaps(x, a, b));
              const state: keyof typeof tone =
                b <= now ? "past" : mine ? "booked" : busy === null ? "unknown" : busy.some((x) => overlaps(x, a, b)) ? "busy" : "free";
              return { k, state, title: `${shortDay(d)} ${hhmm(k)}: ${label[state]}${mine ? ` (${mine.who})` : ""}` };
            });
            const free = cells.filter((c) => c.state === "free").length;
            const weekday = new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" });
            return (
              <div key={d} className="contents">
                <span className="truncate pr-1 leading-6">
                  <b className="font-semibold text-fg">{weekday}</b> {shortDay(d)}
                </span>
                {cells.map((c) => (
                  <span key={c.k} title={c.title} style={nth(r * SLOTS + c.k)} className={cn("mm-pop h-6 rounded-[4px] transition-colors", tone[c.state])} />
                ))}
                <span className="text-right leading-6 font-semibold text-fg tabular-nums">{busy === null ? "—" : free}</span>
              </div>
            );
          })}
        </div>
      </div>
      <ul className="flex flex-wrap gap-4 text-xs text-muted">
        {(["free", "busy", "booked", "past"] as const).map((s) => (
          <li key={s} className="flex items-center gap-1.5">
            <span className={cn("size-3 rounded-[3px]", tone[s])} />
            {label[s]}
          </li>
        ))}
      </ul>
    </div>
  );
}

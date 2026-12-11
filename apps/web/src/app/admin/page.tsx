import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { z } from "zod";
import { BarList, Columns, Donut, Funnel, Gauge, Heatmap, Kpi, Panel, SERIES, lastDays, perDay, tally, weekDelta } from "@/components/admin/charts";
import { AdminShell, Loading, LoginForm, Rating } from "@/components/admin/shell";
import { Badge } from "@/components/ui/badge";
import { adminFetch, Booking, Client, Demo, FeedbackList, ist } from "@/lib/admin";
import { cn } from "@/lib/cn";

const tabs = { overview: "Overview", clients: "Clients", schedules: "Schedules", demos: "Demos", feedback: "Feedback" } as const;
type Tab = keyof typeof tabs;
const Query = z.object({
  tab: z.enum(["overview", "clients", "schedules", "demos", "feedback"]).catch("overview"),
  wrong: z.string().optional().catch("1"),
});

/** Admin: every client, scheduled demo and recorded call, read from the API. */
export default function AdminPage({ searchParams }: PageProps<"/admin">) {
  return (
    <Suspense fallback={<Loading />}>
      {searchParams.then((q) => {
        const { tab, wrong } = Query.parse(q);
        return <Dashboard tab={tab} wrong={!!wrong} />;
      })}
    </Suspense>
  );
}

async function Dashboard({ tab, wrong }: { tab: Tab; wrong: boolean }) {
  const views = { overview, clients: clientsTable, schedules: schedulesTable, demos: demosTable, feedback: feedbackView };
  const table = await views[tab]();
  if (!table) return <LoginForm wrong={wrong} />;
  return (
    <AdminShell>
      <nav className="flex gap-1 rounded-xl border border-line bg-surface-2 p-1">
        {(Object.keys(tabs) as Tab[]).map((t) => (
          <Link
            key={t}
            href={`/admin?tab=${t}`}
            className={cn(
              "rounded-lg px-4 py-1.5 text-sm font-medium transition",
              t === tab ? "bg-surface-3 text-fg" : "text-muted hover:text-fg",
            )}
          >
            {tabs[t]}
          </Link>
        ))}
      </nav>
      {table}
    </AdminShell>
  );
}

/** The report view: headline numbers with trends, then charts of activity, conversion, products, ratings and timing. */
async function overview() {
  const [clients, bookings, demos, fb] = await Promise.all([
    adminFetch("/clients", z.array(Client)),
    adminFetch("/bookings", z.array(Booking)),
    adminFetch("/demos", z.array(Demo)),
    adminFetch("/feedback", FeedbackList),
  ]);
  if (!clients || !bookings || !demos || !fb) return null;
  const s = fb.summary;
  const days = lastDays(30);
  const demoTimes = demos.map((d) => d.createdAt ?? d.lastMessageAt);
  const demoDaily = perDay(days, demoTimes);
  const bookingDaily = perDay(days, bookings.map((b) => b.createdAt));
  const clientDaily = perDay(days, clients.map((c) => c.firstSeen));
  const messages = demos.reduce((n, d) => n + d.messages, 0);
  const now = Date.now();
  const upcoming = bookings
    .filter((b) => b.start && Date.parse(b.start) > now)
    .sort((a, b) => Date.parse(a.start!) - Date.parse(b.start!))
    .slice(0, 6);
  const engaged = [...clients].sort((a, b) => b.demos + b.bookings - (a.demos + a.bookings)).slice(0, 8);
  const topEngaged = Math.max(1, ...engaged.map((c) => c.demos + c.bookings));
  const modes = tally(bookings.map((b) => b.mode), 5).map((m, i) => ({
    ...m,
    color: m.label === "Other" ? SERIES[4]! : SERIES[i]!,
  }));
  const ratingColors = ["#dc2626", "#ef7a5a", "#b45309", "#34b98a", "#059669"]; // 1★ .. 5★, bad to good

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <Kpi label="Clients" value={String(clients.length)} series={clientDaily} delta={weekDelta(clientDaily)} />
        <Kpi label="Demos run" value={String(demos.length)} series={demoDaily} delta={weekDelta(demoDaily)} />
        <Kpi label="Bookings" value={String(bookings.length)} series={bookingDaily} delta={weekDelta(bookingDaily)} />
        <Kpi label="Avg rating" value={s.average === null ? "—" : s.average.toFixed(1)} note={`${s.responses} responses`} />
        <Kpi
          label="Messages"
          value={messages.toLocaleString("en-IN")}
          note={`${demos.length ? (messages / demos.length).toFixed(1) : 0} per demo`}
        />
        <Kpi label="Upcoming" value={String(upcoming.length)} note="scheduled demos ahead" />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Demos per day" note="last 30 days, IST" className="lg:col-span-2">
          <Columns days={days} values={demoDaily} unit="demos" />
        </Panel>
        <Panel title="Conversion funnel">
          <Funnel
            steps={[
              { label: "Clients", value: clients.length },
              { label: "Took a demo", value: clients.filter((c) => c.demos > 0).length },
              { label: "Booked a meeting", value: clients.filter((c) => c.bookings > 0).length },
            ]}
          />
        </Panel>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Panel title="Ratings">
          <Donut
            center={s.average === null ? "—" : s.average.toFixed(1)}
            sub="avg / 5"
            slices={[5, 4, 3, 2, 1].map((n) => ({ label: `${n} ★`, value: s.ratings[n - 1]!, color: ratingColors[n - 1]! }))}
          />
        </Panel>
        <Panel title="Feedback response rate">
          <Gauge value={s.responseRate} label={`${s.responses} of ${s.demos} demos rated`} />
        </Panel>
        <Panel title="Booking mode">
          <Donut center={String(bookings.length)} sub="bookings" slices={modes} />
        </Panel>
        <Panel title="Bookings per day" note="last 30 days">
          <Columns days={days} values={bookingDaily} color={SERIES[1]} unit="bookings" />
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Top products" note="by demos">
          <BarList items={tally(demos.map((d) => d.productName))} />
        </Panel>
        <Panel title="Bookings by department">
          <BarList items={tally(bookings.map((b) => b.department))} color={SERIES[1]} />
        </Panel>
        <Panel title="Sales owners" note="by bookings">
          <BarList items={tally(bookings.map((b) => b.ownerName))} color={SERIES[3]} />
        </Panel>
      </div>

      <Panel title="When demos happen" note="weekday × hour, IST">
        <Heatmap times={demoTimes} />
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Most engaged clients" note="demos + bookings">
          <Table
            head={["Client", "Company", "Demos", "Bookings", "Engagement"]}
            rows={engaged.map((c) => [
              c.name || c.email,
              c.company,
              c.demos,
              c.bookings,
              <span key="e" className="flex h-2 w-28 rounded-full bg-surface-2">
                <span className="block rounded-full bg-brand" style={{ width: `${((c.demos + c.bookings) / topEngaged) * 100}%` }} />
              </span>,
            ])}
          />
        </Panel>
        <Panel title="Coming up" note="next scheduled demos">
          {upcoming.length ? (
            <ul className="flex flex-col divide-y divide-line">
              {upcoming.map((b) => (
                <li key={b.id} className="flex items-center gap-3 py-2.5">
                  <span className="flex w-14 shrink-0 flex-col items-center rounded-lg bg-brand-soft py-1 text-brand-light">
                    <span className="text-[10px] font-semibold uppercase">
                      {new Date(b.start!).toLocaleDateString("en-IN", { month: "short", timeZone: "Asia/Kolkata" })}
                    </span>
                    <span className="font-display text-lg leading-none font-semibold">
                      {new Date(b.start!).toLocaleDateString("en-IN", { day: "numeric", timeZone: "Asia/Kolkata" })}
                    </span>
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-medium text-fg">
                      {b.name || b.email} {b.company && <span className="text-subtle">· {b.company}</span>}
                    </span>
                    <span className="truncate text-xs text-subtle">
                      {ist(b.start)} · {b.productName || "—"} {b.ownerName && `· with ${b.ownerName}`}
                    </span>
                  </span>
                  {b.mode && (
                    <Badge className="ml-auto" tone="brand">
                      {b.mode}
                    </Badge>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">No demos scheduled ahead.</p>
          )}
        </Panel>
      </div>
    </div>
  );
}

async function clientsTable() {
  const rows = await adminFetch("/clients", z.array(Client));
  if (!rows) return null;
  return (
    <Table
      head={["Name", "Email", "Company", "Demos", "Bookings", "First seen", "Last seen"]}
      rows={rows.map((c) => [c.name, c.email, c.company, c.demos, c.bookings, ist(c.firstSeen), ist(c.lastSeen)])}
    />
  );
}

async function schedulesTable() {
  const rows = await adminFetch("/bookings", z.array(Booking));
  if (!rows) return null;
  return (
    <Table
      head={["When", "Name", "Email", "Company", "Product", "Goal", "Mode", "Department", "Owner", "Session", "Booked at"]}
      rows={rows.map((b) => [
        ist(b.start),
        b.name,
        b.email,
        b.company,
        <ProductCell key="p" name={b.productName} url={b.productUrl} />,
        b.goal,
        b.mode,
        b.department,
        b.ownerName,
        <DemoLink key="s" id={b.sessionId} />,
        ist(b.createdAt),
      ])}
    />
  );
}

async function demosTable() {
  const rows = await adminFetch("/demos", z.array(Demo));
  if (!rows) return null;
  return (
    <Table
      head={["When", "Client", "Email", "Company", "Product", "Messages", "Rating", "Last activity", ""]}
      rows={rows.map((d) => [
        ist(d.createdAt ?? d.lastMessageAt),
        d.name,
        d.email,
        d.company,
        <ProductCell key="p" name={d.productName} url={d.productUrl} />,
        d.messages,
        d.rating ? <Rating key="r" value={d.rating} /> : null,
        ist(d.lastMessageAt),
        <DemoLink key="l" id={d.id} label="View" />,
      ])}
    />
  );
}

/** How prospects rated their demos: headline numbers, the spread of ratings, what they picked, and every response. */
async function feedbackView() {
  const data = await adminFetch("/feedback", FeedbackList);
  if (!data) return null;
  const { summary: s, rows } = data;
  const most = Math.max(1, ...s.ratings);
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Average rating" value={s.average === null ? "—" : `${s.average.toFixed(1)} / 5`} />
        <Stat label="Responses" value={String(s.responses)} />
        <Stat label="Response rate" value={`${Math.round(s.responseRate * 100)}%`} note={`of ${s.demos} demos`} />
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Box title="Ratings">
          <ul className="flex flex-col gap-2">
            {[5, 4, 3, 2, 1].map((n) => {
              const count = s.ratings[n - 1]!;
              return (
                <li key={n} className="flex items-center gap-3 text-sm">
                  <span className="w-8 text-subtle">{n} ★</span>
                  <span className="h-2.5 flex-1 rounded-full bg-surface-3">
                    <span
                      className={cn("block h-full rounded-full", n >= 4 ? "bg-success" : n <= 2 ? "bg-danger" : "bg-warning")}
                      style={{ width: `${(count / most) * 100}%` }}
                    />
                  </span>
                  <span className="w-8 text-right text-fg tabular-nums">{count}</span>
                </li>
              );
            })}
          </ul>
        </Box>
        <Box title="What they picked">
          {s.tags.length ? (
            <div className="flex flex-wrap gap-2">
              {s.tags.map((t) => (
                <Badge key={t.tag} tone={t.good ? "success" : "danger"}>
                  {t.tag} · {t.count}
                </Badge>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted">No quick picks yet.</p>
          )}
        </Box>
      </div>
      <Table
        head={["When", "Client", "Company", "Product", "Rating", "Picked", "Comment", ""]}
        rows={rows.map((f) => [
          ist(f.at),
          f.name || f.email,
          f.company,
          f.productName,
          <Rating key="r" value={f.rating} />,
          f.tags.join(", "),
          f.comment && <span className="block max-w-md whitespace-pre-wrap">{f.comment}</span>,
          <DemoLink key="l" id={f.demoId} label="View" />,
        ])}
      />
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-2xl border border-line bg-surface-2 p-5">
      <p className="text-xs text-subtle">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-fg tabular-nums">{value}</p>
      {note && <p className="text-xs text-subtle">{note}</p>}
    </div>
  );
}

function Box({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-line bg-surface-2 p-5">
      <h2 className="text-sm font-semibold text-fg">{title}</h2>
      {children}
    </section>
  );
}

function ProductCell({ name, url }: { name?: string | null; url?: string | null }) {
  return (
    <span className="flex flex-col">
      <span>{name || "—"}</span>
      {url && <span className="max-w-56 truncate text-xs text-subtle">{url}</span>}
    </span>
  );
}

function DemoLink({ id, label }: { id: string; label?: string }) {
  return (
    <Link href={`/admin/demos/${encodeURIComponent(id)}`} className="font-medium text-brand hover:underline">
      {label ?? id}
    </Link>
  );
}

/** Spreadsheet-style grid: row numbers, cell gridlines, banded rows, sticky header and a row count. */
function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  if (!rows.length) return <p className="py-10 text-center text-sm text-muted">Nothing here yet.</p>;
  return (
    <div className="overflow-hidden rounded-2xl border border-line-strong bg-canvas shadow-panel">
      <div className="max-h-[70vh] overflow-auto">
        <table className="w-full border-collapse text-left text-sm">
          <thead className="sticky top-0 z-10 bg-surface-2 text-xs text-muted">
            <tr>
              <th className="w-10 border-r border-b border-line-strong px-2 py-2.5 text-center font-semibold">#</th>
              {head.map((h, i) => (
                <th key={i} className="border-r border-b border-line-strong px-3 py-2.5 font-semibold whitespace-nowrap last:border-r-0">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="even:bg-surface hover:bg-brand-soft">
                <td className="border-r border-b border-line bg-surface-2 px-2 py-2 text-center text-xs text-subtle tabular-nums">
                  {i + 1}
                </td>
                {r.map((cell, j) => (
                  <td
                    key={j}
                    className={cn(
                      "border-r border-b border-line px-3 py-2 align-top text-fg last:border-r-0",
                      typeof cell === "number" && "text-right tabular-nums",
                    )}
                  >
                    {cell === null || cell === undefined || cell === "" ? <span className="text-subtle">—</span> : cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="border-t border-line-strong bg-surface-2 px-3 py-1.5 text-xs text-subtle">
        {rows.length} {rows.length === 1 ? "row" : "rows"}
      </div>
    </div>
  );
}


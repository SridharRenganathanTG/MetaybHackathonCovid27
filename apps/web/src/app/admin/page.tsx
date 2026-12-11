import Form from "next/form";
import Link from "next/link";
import { type CSSProperties, Fragment, Suspense, type ReactNode } from "react";
import { z } from "zod";
import { AvailabilityGrid, BarList, Columns, Donut, Funnel, Gauge, Heatmap, Kpi, Panel, SERIES, lastDays, perDay, tally, weekDelta } from "@/components/admin/charts";
import { NavLink, SubmitButton } from "@/components/admin/nav-link";
import { AdminShell, AdminSkeleton, LoginForm, Rating } from "@/components/admin/shell";
import { Badge } from "@/components/ui/badge";
import { adminFetch, Booking, Client, Demo, FeedbackList, ist, teamAvailability } from "@/lib/admin";
import { cn } from "@/lib/cn";
import { AdminFilters } from "@/lib/server/data";

const tabs = { overview: "Overview", clients: "Clients", schedules: "Schedules", demos: "Demos", feedback: "Feedback" } as const;
type Tab = keyof typeof tabs;
const Query = AdminFilters.extend({
  tab: z.enum(["overview", "clients", "schedules", "demos", "feedback"]).catch("overview"),
  wrong: z.string().optional().catch("1"),
  page: z.coerce.number().int().min(1).catch(1),
});
/** What a tab view gets: the filters, the page, and a link to another page with the same filters. */
type View = { f: AdminFilters; page: number; href: (page: number) => string };
const PAGE_SIZE = 15;

// Which extra filters each tab offers, what its search looks in, and what its dates mean.
const tabFilters: Record<Tab, { extra: ("product" | "mode" | "rating")[]; search: string; dates: string }> = {
  overview: { extra: [], search: "", dates: "" },
  clients: { extra: ["product"], search: "name, email or company", dates: "Last seen" },
  schedules: { extra: ["product", "mode"], search: "name, company, goal or owner", dates: "Meeting" },
  demos: { extra: ["product", "rating"], search: "name, company, or anything said in the call", dates: "Demo date" },
  feedback: { extra: ["product", "rating"], search: "comments, name or company", dates: "Rated on" },
};

/** Admin: every client, scheduled demo and recorded call, read from the API. */
export default function AdminPage({ searchParams }: PageProps<"/admin">) {
  return (
    <Suspense fallback={<AdminSkeleton />}>
      {searchParams.then((q) => <Dashboard q={Query.parse(q)} />)}
    </Suspense>
  );
}

async function Dashboard({ q }: { q: z.infer<typeof Query> }) {
  const { tab, wrong, page, ...f } = q;
  const href = (p: number) => {
    const params = new URLSearchParams({ tab });
    for (const [k, v] of Object.entries(f)) if (v !== undefined && v !== "") params.set(k, String(v));
    if (p > 1) params.set("page", String(p));
    return `/admin?${params}`;
  };
  const views = { overview, clients: clientsTable, schedules: schedulesTable, demos: demosTable, feedback: feedbackView };
  const [table, products] = await Promise.all([
    views[tab]({ f, page, href }),
    tab === "overview" ? [] : adminFetch("/products", z.array(z.string())),
  ]);
  if (!table) return <LoginForm wrong={!!wrong} />;
  return (
    <AdminShell>
      <nav className="mm-in flex w-fit gap-1 rounded-xl border border-line bg-surface-2 p-1">
        {(Object.keys(tabs) as Tab[]).map((t) => (
          <NavLink
            key={t}
            spin
            href={`/admin?tab=${t}`}
            aria-current={t === tab ? "page" : undefined}
            className={cn(
              "flex items-center gap-2 rounded-lg px-4 py-1.5 text-sm font-medium transition-all duration-300",
              t === tab ? "bg-canvas text-fg shadow-panel" : "text-muted hover:bg-surface-3 hover:text-fg",
            )}
          >
            {tabs[t]}
          </NavLink>
        ))}
      </nav>
      {tab !== "overview" && <Filters tab={tab} f={f} products={products ?? []} />}
      {/* Keyed by the URL, so every tab, page or search plays its entrance again. */}
      <div key={href(page)} className="flex flex-col gap-4">
        {table}
      </div>
    </AdminShell>
  );
}

/** Search box and filters, sent as a GET form: the URL holds them, and the database does the searching. */
function Filters({ tab, f, products }: { tab: Tab; f: AdminFilters; products: string[] }) {
  const { extra, search, dates } = tabFilters[tab];
  const pill =
    "h-10 rounded-xl border border-transparent bg-surface px-3 text-sm text-fg transition hover:bg-surface-2 focus:border-brand focus:bg-canvas focus:ring-4 focus:ring-brand/15 focus:outline-none";
  const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
  // Applied filters as chips; each links to the same view without that filter.
  const chips = (
    [
      ["q", f.q && `“${f.q}”`],
      ["product", f.product],
      ["mode", f.mode && `${f.mode[0]!.toUpperCase()}${f.mode.slice(1)}`],
      ["rating", f.rating && `${f.rating} ★`],
      ["from", f.from && `From ${day(f.from)}`],
      ["to", f.to && `Until ${day(f.to)}`],
    ] as const
  ).filter((c): c is readonly [keyof AdminFilters, string] => !!c[1]);
  const without = (k: keyof AdminFilters) => {
    const params = new URLSearchParams({ tab });
    for (const [key, v] of Object.entries(f)) if (key !== k && v !== undefined && v !== "") params.set(key, String(v));
    return `/admin?${params}`;
  };
  return (
    <Form action="/admin" className="mm-in flex flex-col gap-2 rounded-2xl border border-line bg-canvas p-2 shadow-panel">
      {/* Keyed by the applied filters (a plain element, not the component), so Clear also empties the fields. */}
      <div key={JSON.stringify(f)} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="tab" value={tab} />
        <label className="relative flex min-w-64 flex-1 items-center">
          <span className="sr-only">Search</span>
          <svg aria-hidden viewBox="0 0 20 20" className="pointer-events-none absolute left-3 size-4 text-subtle">
            <circle cx="9" cy="9" r="6" fill="none" stroke="currentColor" strokeWidth="2" />
            <path d="m14 14 4 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
          <input type="search" name="q" defaultValue={f.q} placeholder={`Search ${search}…`} className={cn(pill, "w-full pl-9")} />
        </label>
        {extra.includes("product") && (
          <select name="product" aria-label="Product" defaultValue={f.product ?? ""} className={pill}>
            <option value="">All products</option>
            {products.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        )}
        {extra.includes("mode") && (
          <select name="mode" aria-label="Mode" defaultValue={f.mode ?? ""} className={pill}>
            <option value="">Any mode</option>
            <option value="assisted">Assisted</option>
            <option value="solo">Solo</option>
          </select>
        )}
        {extra.includes("rating") && (
          <select name="rating" aria-label="Rating" defaultValue={f.rating ?? ""} className={pill}>
            <option value="">Any rating</option>
            {[5, 4, 3, 2, 1].map((n) => (
              <option key={n} value={n}>
                {"★".repeat(n)} {n}
              </option>
            ))}
          </select>
        )}
        <div className="flex h-10 items-center gap-1 rounded-xl bg-surface pr-1 pl-3 text-sm">
          <span className="text-xs font-medium whitespace-nowrap text-subtle">{dates}</span>
          <input type="date" name="from" aria-label={`${dates} from`} defaultValue={f.from} className="rounded-lg bg-transparent px-1.5 py-1 text-fg focus:bg-canvas focus:outline-none" />
          <span className="text-subtle">→</span>
          <input type="date" name="to" aria-label={`${dates} to`} defaultValue={f.to} className="rounded-lg bg-transparent px-1.5 py-1 text-fg focus:bg-canvas focus:outline-none" />
        </div>
        <SubmitButton className="h-10 rounded-xl bg-brand px-5 text-sm font-semibold text-white shadow-glow transition hover:bg-brand-hover active:scale-95 disabled:opacity-70" />
      </div>
      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-line px-1 pt-2 text-xs">
          <span className="mr-1 text-subtle">Filtered by</span>
          {chips.map(([k, text]) => (
            <NavLink
              key={k}
              href={without(k)}
              aria-label={`Remove filter ${text}`}
              className="group flex items-center gap-1 rounded-full border border-brand/30 bg-brand-soft py-0.5 pr-1.5 pl-2.5 font-medium text-brand-light transition hover:border-brand"
            >
              {text}
              <span aria-hidden className="text-brand/60 transition group-hover:text-brand">✕</span>
            </NavLink>
          ))}
          <NavLink href={`/admin?tab=${tab}`} className="ml-1 font-medium text-muted underline-offset-2 hover:text-fg hover:underline">
            Clear all
          </NavLink>
        </div>
      )}
    </Form>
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
        <Kpi i={0} label="Clients" value={String(clients.length)} series={clientDaily} delta={weekDelta(clientDaily)} />
        <Kpi i={1} label="Demos run" value={String(demos.length)} series={demoDaily} delta={weekDelta(demoDaily)} />
        <Kpi i={2} label="Bookings" value={String(bookings.length)} series={bookingDaily} delta={weekDelta(bookingDaily)} />
        <Kpi i={3} label="Avg rating" value={s.average === null ? "—" : s.average.toFixed(1)} note={`${s.responses} responses`} />
        <Kpi
          i={5}
          label="Messages"
          value={messages.toLocaleString("en-IN")}
          note={`${demos.length ? (messages / demos.length).toFixed(1) : 0} per demo`}
        />
        <Kpi i={4} label="Upcoming" value={String(upcoming.length)} note="scheduled demos ahead" />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel i={6} title="Demos per day" note="last 30 days, IST" className="lg:col-span-2">
          <Columns days={days} values={demoDaily} unit="demos" />
        </Panel>
        <Panel i={7} title="Conversion funnel">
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
        <Panel i={8} title="Ratings">
          <Donut
            center={s.average === null ? "—" : s.average.toFixed(1)}
            sub="avg / 5"
            slices={[5, 4, 3, 2, 1].map((n) => ({ label: `${n} ★`, value: s.ratings[n - 1]!, color: ratingColors[n - 1]! }))}
          />
        </Panel>
        <Panel i={9} title="Feedback response rate">
          <Gauge value={s.responseRate} label={`${s.responses} of ${s.demos} demos rated`} />
        </Panel>
        <Panel i={10} title="Booking mode">
          <Donut center={String(bookings.length)} sub="bookings" slices={modes} />
        </Panel>
        <Panel i={11} title="Bookings per day" note="last 30 days">
          <Columns days={days} values={bookingDaily} color={SERIES[1]} unit="bookings" />
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel i={12} title="Top products" note="by demos">
          <BarList items={tally(demos.map((d) => d.productName))} />
        </Panel>
        <Panel i={13} title="Bookings by department">
          <BarList items={tally(bookings.map((b) => b.department))} color={SERIES[1]} />
        </Panel>
        <Panel i={14} title="Sales owners" note="by bookings">
          <BarList items={tally(bookings.map((b) => b.ownerName))} color={SERIES[3]} />
        </Panel>
      </div>

      <Panel i={15} title="When demos happen" note="weekday × hour, IST">
        <Heatmap times={demoTimes} />
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel i={16} title="Most engaged clients" note="demos + bookings">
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
        <Panel i={17} title="Coming up" note="next scheduled demos">
          {upcoming.length ? (
            <ul className="flex flex-col divide-y divide-line">
              {upcoming.map((b) => (
                <li key={b.id} className="flex items-center gap-3 py-2.5">
                  <span
                    className={cn(
                      "flex w-14 shrink-0 flex-col items-center rounded-lg py-1",
                      // Starting within a day: shakes once so it gets noticed.
                      Date.parse(b.start!) - now < 86_400_000 ? "mm-shake bg-human-soft text-human" : "bg-brand-soft text-brand-light",
                    )}
                  >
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

async function clientsTable({ f, page, href }: View) {
  const rows = await adminFetch("/clients", z.array(Client), f);
  if (!rows) return null;
  return (
    <Table
      page={page}
      href={href}
      head={["Name", "Email", "Company", "Demos", "Bookings", "First seen", "Last seen"]}
      rows={rows.map((c) => [c.name, c.email, c.company, c.demos, c.bookings, ist(c.firstSeen), ist(c.lastSeen)])}
    />
  );
}

/** The team's week (calendar busy times plus MetaMate bookings) above every scheduled demo. */
async function schedulesTable({ f, page, href }: View) {
  const rows = await adminFetch("/bookings", z.array(Booking), f);
  if (!rows) return null; // not logged in: don't touch the calendar
  const days = lastDays(7, Date.now() + 6 * 86_400_000); // today and the next 6 days, IST
  const [week, cal] = await Promise.all([
    adminFetch("/bookings", z.array(Booking), { from: days[0], to: days[6] }),
    teamAvailability(new Date(`${days[0]}T00:00:00+05:30`), new Date(`${days[6]}T23:59:59+05:30`)),
  ]);
  const booked = (week ?? [])
    .filter((b) => b.start && b.end)
    .map((b) => ({ start: b.start!, end: b.end!, who: b.name || b.email || "booking" }));
  return (
    <>
      <Panel title="Team availability" note={"enabled" in cal && cal.enabled ? `${cal.calendar} · next 7 days, 10:00–18:00 IST` : "next 7 days, 10:00–18:00 IST"}>
        <AvailabilityGrid days={days} now={Date.now()} busy={"enabled" in cal && cal.enabled ? cal.busy : null} booked={booked} />
        {"error" in cal && (
          <p className="text-xs text-warning">
            Couldn&apos;t read the team calendar ({cal.error}), so only MetaMate bookings are shown.
          </p>
        )}
        {"enabled" in cal && !cal.enabled && (
          <p className="text-xs text-muted">
            Google Calendar isn&apos;t set up on the agent (GOOGLE_OAUTH_CREDENTIALS), so only MetaMate bookings are shown.
          </p>
        )}
      </Panel>
      <Table
        page={page}
        href={href}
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
    </>
  );
}

async function demosTable({ f, page, href }: View) {
  const rows = await adminFetch("/demos", z.array(Demo), f);
  if (!rows) return null;
  return (
    <Table
      page={page}
      href={href}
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
async function feedbackView({ f, page, href }: View) {
  const data = await adminFetch("/feedback", FeedbackList, f);
  if (!data) return null;
  const { summary: s, rows } = data;
  const most = Math.max(1, ...s.ratings);
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Kpi i={0} label="Average rating" value={s.average === null ? "—" : `${s.average.toFixed(1)} / 5`} />
        <Kpi i={1} label="Responses" value={String(s.responses)} />
        <Kpi i={2} label="Response rate" value={`${Math.round(s.responseRate * 100)}%`} note={`of ${s.demos} demos`} />
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Panel i={3} title="Ratings">
          <ul className="flex flex-col gap-2">
            {[5, 4, 3, 2, 1].map((n) => {
              const count = s.ratings[n - 1]!;
              return (
                <li key={n} className="flex items-center gap-3 text-sm">
                  <span className="w-8 text-subtle">{n} ★</span>
                  <span className="h-2.5 flex-1 rounded-full bg-surface-3">
                    <span
                      className={cn("mm-grow-x block h-full rounded-full", n >= 4 ? "bg-success" : n <= 2 ? "bg-danger" : "bg-warning")}
                      style={{ width: `${(count / most) * 100}%`, ...({ "--i": 5 - n } as CSSProperties) }}
                    />
                  </span>
                  <span className="w-8 text-right text-fg tabular-nums">{count}</span>
                </li>
              );
            })}
          </ul>
        </Panel>
        <Panel i={4} title="What they picked">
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
        </Panel>
      </div>
      <Table
        page={page}
        href={href}
        head={["When", "Client", "Company", "Product", "Rating", "Picked", "Comment", ""]}
        rows={rows.map((r) => [
          ist(r.at),
          r.name || r.email,
          r.company,
          r.productName,
          <Rating key="r" value={r.rating} />,
          r.tags.join(", "),
          r.comment && <span className="block max-w-md whitespace-pre-wrap">{r.comment}</span>,
          <DemoLink key="l" id={r.demoId} label="View" />,
        ])}
      />
    </div>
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

/**
 * Spreadsheet-style grid: row numbers, cell gridlines, banded rows, sticky header. With href it shows PAGE_SIZE rows
 * per page and a pager; without, every row.
 */
function Table({ head, rows: all, page = 1, href }: { head: string[]; rows: ReactNode[][]; page?: number; href?: View["href"] }) {
  if (!all.length)
    return (
      <p className="mm-in rounded-2xl border border-dashed border-line-strong py-12 text-center text-sm text-muted">
        Nothing matches. Try a different search or clear the filters.
      </p>
    );
  const pages = href ? Math.ceil(all.length / PAGE_SIZE) : 1;
  const current = Math.min(page, pages);
  const offset = href ? (current - 1) * PAGE_SIZE : 0;
  const rows = href ? all.slice(offset, offset + PAGE_SIZE) : all;
  return (
    <div className="mm-in overflow-hidden rounded-2xl border border-line-strong bg-canvas shadow-panel">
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
              <tr
                key={i}
                style={{ "--i": Math.min(i, 15) } as CSSProperties}
                className="mm-in transition-colors even:bg-surface hover:bg-brand-soft"
              >
                <td className="border-r border-b border-line bg-surface-2 px-2 py-2 text-center text-xs text-subtle tabular-nums">
                  {offset + i + 1}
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
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-strong bg-surface-2 px-3 py-2 text-xs text-subtle">
        <span className="tabular-nums">
          {pages > 1 ? `Showing ${offset + 1}–${offset + rows.length} of ${all.length}` : `${all.length} ${all.length === 1 ? "row" : "rows"}`}
        </span>
        {href && pages > 1 && <Pager page={current} pages={pages} href={href} />}
      </div>
    </div>
  );
}

/** ‹ Prev · 1 … 4 5 6 … 12 · Next › */
function Pager({ page, pages, href }: { page: number; pages: number; href: View["href"] }) {
  const nums = [...new Set([1, page - 1, page, page + 1, pages])].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  const btn = "flex h-7 min-w-7 items-center justify-center rounded-lg px-2 font-medium transition-all duration-200";
  const step = (to: number, label: string) =>
    to < 1 || to > pages ? (
      <span className={cn(btn, "text-line-strong")}>{label}</span>
    ) : (
      <NavLink href={href(to)} className={cn(btn, "text-muted hover:bg-surface-3 hover:text-fg active:scale-90")}>
        {label}
      </NavLink>
    );
  return (
    <nav aria-label="Pages" className="flex items-center gap-1">
      {step(page - 1, "‹ Prev")}
      {nums.map((n, k) => (
        <Fragment key={n}>
          {k > 0 && n - nums[k - 1]! > 1 && <span className="px-1">…</span>}
          <NavLink
            href={href(n)}
            aria-current={n === page ? "page" : undefined}
            className={cn(
              btn,
              "tabular-nums active:scale-90",
              n === page ? "bg-brand text-white shadow-glow" : "text-muted hover:bg-surface-3 hover:text-fg",
            )}
          >
            {n}
          </NavLink>
        </Fragment>
      ))}
      {step(page + 1, "Next ›")}
    </nav>
  );
}


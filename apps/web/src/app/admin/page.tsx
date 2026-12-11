import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { z } from "zod";
import { AdminShell, Loading, LoginForm, Rating } from "@/components/admin/shell";
import { Badge } from "@/components/ui/badge";
import { adminFetch, Booking, Client, Demo, FeedbackList, ist } from "@/lib/admin";
import { cn } from "@/lib/cn";

const tabs = { clients: "Clients", schedules: "Schedules", demos: "Demos", feedback: "Feedback" } as const;
type Tab = keyof typeof tabs;
const Query = z.object({
  tab: z.enum(["clients", "schedules", "demos", "feedback"]).catch("clients"),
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
  const views = { clients: clientsTable, schedules: schedulesTable, demos: demosTable, feedback: feedbackView };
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

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  if (!rows.length) return <p className="py-10 text-center text-sm text-muted">Nothing here yet.</p>;
  return (
    <div className="overflow-x-auto rounded-2xl border border-line bg-surface-2">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-line text-xs text-subtle">
          <tr>
            {head.map((h, i) => (
              <th key={i} className="px-4 py-3 font-medium whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-line last:border-0">
              {r.map((cell, j) => (
                <td key={j} className="px-4 py-3 align-top text-fg">
                  {cell === null || cell === undefined || cell === "" ? <span className="text-subtle">—</span> : cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}


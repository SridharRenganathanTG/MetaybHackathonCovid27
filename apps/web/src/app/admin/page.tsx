import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { z } from "zod";
import { AdminShell, Loading, LoginForm } from "@/components/admin/shell";
import { adminFetch, Booking, Client, Demo, ist } from "@/lib/admin";
import { cn } from "@/lib/cn";

const tabs = { clients: "Clients", schedules: "Schedules", demos: "Demos" } as const;
type Tab = keyof typeof tabs;
const Query = z.object({ tab: z.enum(["clients", "schedules", "demos"]).catch("clients"), wrong: z.string().optional().catch("1") });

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
  const table =
    tab === "clients" ? await clientsTable() : tab === "schedules" ? await schedulesTable() : await demosTable();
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
      head={["When", "Client", "Email", "Company", "Product", "Messages", "Last activity", ""]}
      rows={rows.map((d) => [
        ist(d.createdAt ?? d.lastMessageAt),
        d.name,
        d.email,
        d.company,
        <ProductCell key="p" name={d.productName} url={d.productUrl} />,
        d.messages,
        ist(d.lastMessageAt),
        <DemoLink key="l" id={d.id} label="View" />,
      ])}
    />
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


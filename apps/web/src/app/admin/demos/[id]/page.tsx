import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { AdminShell, Loading, LoginForm } from "@/components/admin/shell";
import { adminFetch, DemoDetail, ist } from "@/lib/admin";
import { cn } from "@/lib/cn";

/** One recorded demo: who, what product, the booking if it was scheduled, and the whole conversation. */
export default function AdminDemoPage({ params }: PageProps<"/admin/demos/[id]">) {
  return (
    <Suspense fallback={<Loading />}>
      {params.then(({ id }) => (
        <Detail id={id} />
      ))}
    </Suspense>
  );
}

async function Detail({ id }: { id: string }) {
  const data = await adminFetch(`/demos/${encodeURIComponent(id)}`, DemoDetail);
  if (!data) return <LoginForm />;
  const { demo, booking, messages } = data;
  const client = demo?.name || booking?.name || "Client";

  return (
    <AdminShell>
      <Link href="/admin?tab=demos" className="text-sm text-muted hover:text-fg">
        ← All demos
      </Link>
      <div className="grid gap-4 md:grid-cols-2">
        <Panel title="Demo">
          <Field label="Session">{id}</Field>
          <Field label="Client">{demo?.name || booking?.name}</Field>
          <Field label="Email">{demo?.email || booking?.email}</Field>
          <Field label="Company">{demo?.company || booking?.company}</Field>
          <Field label="Product">{demo?.productName || booking?.productName}</Field>
          <Field label="Product URL">{demo?.productUrl || booking?.productUrl}</Field>
          <Field label="Started">{demo?.createdAt && ist(demo.createdAt)}</Field>
        </Panel>
        <Panel title="Booking">
          {booking ? (
            <>
              <Field label="When">{`${ist(booking.start)} – ${ist(booking.end)}`}</Field>
              <Field label="Goal">{booking.goal}</Field>
              <Field label="Mode">{booking.mode}</Field>
              <Field label="Department">{booking.department}</Field>
              <Field label="Owner">{booking.ownerName}</Field>
              <Field label="Booked at">{ist(booking.createdAt)}</Field>
            </>
          ) : (
            <p className="text-sm text-muted">Not scheduled: started right away.</p>
          )}
        </Panel>
      </div>

      <Panel title={`Conversation (${messages.length})`}>
        {messages.length === 0 && <p className="text-sm text-muted">No messages recorded.</p>}
        <ol className="flex flex-col gap-3">
          {messages.map((m) =>
            m.speaker === "system" ? (
              <li key={m.id} className="text-center text-xs text-subtle italic">
                {m.text} · {ist(m.at)}
              </li>
            ) : (
              <li key={m.id} className={cn("flex flex-col", m.speaker === "prospect" ? "items-end" : "items-start")}>
                <span className="mb-1 text-xs text-subtle">
                  {m.speaker === "prospect" ? client : m.speaker === "agent" ? "MetaMate" : m.name || "Teammate"} ·{" "}
                  {ist(m.at)}
                </span>
                <p
                  className={cn(
                    "max-w-[75%] rounded-2xl px-4 py-2 text-sm whitespace-pre-wrap",
                    m.speaker === "prospect"
                      ? "bg-brand/15 text-fg"
                      : m.speaker === "human"
                        ? "border border-human/40 bg-surface-3 text-fg"
                        : "bg-surface-3 text-fg",
                  )}
                >
                  {m.text}
                </p>
              </li>
            ),
          )}
        </ol>
      </Panel>
    </AdminShell>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-line bg-surface-2 p-5">
      <h2 className="text-sm font-semibold text-fg">{title}</h2>
      {children}
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 text-sm">
      <span className="w-28 shrink-0 text-subtle">{label}</span>
      <span className="break-all text-fg">{children || "—"}</span>
    </div>
  );
}

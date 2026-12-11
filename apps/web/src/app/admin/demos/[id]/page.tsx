import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import type { z } from "zod";
import { AdminShell, Loading, LoginForm } from "@/components/admin/shell";
import { ReportActions, ReportBody } from "@/components/report/call-report";
import { adminFetch, DemoDetail, ist } from "@/lib/admin";
import { cn } from "@/lib/cn";
import { transcript } from "@/lib/server/data";
import { analyse, buildReport, callReportFrom } from "@/lib/server/report";

/** One recorded demo: the same report the prospect gets after the call, the conversation, analysis, and the booking. */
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
  const report = callReportFrom(id, data);

  return (
    <AdminShell>
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link href="/admin?tab=demos" className="text-sm text-muted hover:text-fg">
          ← All demos
        </Link>
        {messages.length > 0 && (
          <div className="flex gap-2">
            <ReportActions report={report} />
          </div>
        )}
      </div>

      {messages.length > 0 ? (
        <>
          <ReportBody report={report} transcript={<Conversation messages={messages} client={client} />} />
          <Suspense fallback={<Panel title="Analysis">Analysing the call…</Panel>}>
            <Analysis id={id} />
          </Suspense>
        </>
      ) : (
        <Panel title="Conversation">
          <p className="text-sm text-muted">No messages recorded.</p>
        </Panel>
      )}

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
    </AdminShell>
  );
}

/** The whole conversation as chat bubbles, with exact times. */
function Conversation({ messages, client }: { messages: z.infer<typeof DemoDetail>["messages"]; client: string }) {
  return (
    <Panel title={`Conversation (${messages.length})`}>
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
  );
}

/** The server's read of the call: where they got lost and what the product team should hear (LLM when configured). */
async function Analysis({ id }: { id: string }) {
  const rows = await transcript(id);
  const a = await analyse(buildReport(id, rows), rows);
  return (
    <Panel title={a.analysedBy === "llm" ? "AI analysis" : "Analysis"}>
      {a.summary && <p className="text-sm leading-6 text-fg">{a.summary}</p>}
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <h3 className="mb-2 text-xs font-medium text-subtle">Where they got lost ({a.confusion.length})</h3>
          {a.confusion.length ? (
            <ul className="flex flex-col gap-2">
              {a.confusion.map((c) => (
                <li key={c.messageId} className="rounded-xl border border-warning/30 bg-warning/10 px-3 py-2 text-sm">
                  <p className="text-fg">&ldquo;{c.text}&rdquo;</p>
                  <p className="mt-1 text-xs text-muted">
                    {c.reason} · {ist(c.at.toISOString())}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">No confusion spotted.</p>
          )}
        </div>
        <div>
          <h3 className="mb-2 text-xs font-medium text-subtle">For the product team</h3>
          {a.productFeedback.length ? (
            <ul className="flex list-disc flex-col gap-1.5 pl-5 text-sm text-fg">
              {a.productFeedback.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">
              {a.analysedBy === "llm" ? "Nothing to pass on." : "Needs the LLM (LLM_BASE_URL, LLM_API_KEY)."}
            </p>
          )}
        </div>
      </div>
    </Panel>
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

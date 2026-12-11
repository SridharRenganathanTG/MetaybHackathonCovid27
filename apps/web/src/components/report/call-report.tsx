"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Logo } from "@/components/brand/logo";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { analyze, loadReport, sampleReport, type CallReport } from "@/lib/demo/report";
import { departmentLabel } from "@/lib/demo/types";

export function CallReportView({ sessionId }: { sessionId: string }) {
  const [report, setReport] = useState<CallReport | null>(null);
  const [sample, setSample] = useState(false);

  // Saved in this browser when the call ended; otherwise show a sample so the page is never empty.
  useEffect(() => {
    const saved = loadReport(sessionId);
    setSample(!saved);
    setReport(saved ?? sampleReport(sessionId));
  }, [sessionId]);

  if (!report) return <div className="p-10 text-center text-muted">Loading the report…</div>;

  return (
    <div className="mx-auto max-w-5xl px-6 py-8 print:py-0">
      <header className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Logo />
        <div className="flex gap-2">
          <ReportActions report={report} />
          <ButtonLink href="/demo/new">Start another demo</ButtonLink>
        </div>
      </header>

      {sample && (
        <p className="mt-6 rounded-xl border border-warning/30 bg-canvas/80 px-4 py-2 text-sm text-warning print:hidden">
          No saved call was found in this browser, so this is a sample report.
        </p>
      )}

      <ReportBody report={report} />
    </div>
  );
}

// India time, like the rest of the app (and the same on the server and in the browser).
const when = (at: number) =>
  new Date(at).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  });

/** Copy summary and Save as PDF. */
export function ReportActions({ report }: { report: CallReport }) {
  const [copied, setCopied] = useState(false);

  function copySummary() {
    const r = analyze(report);
    const text = [
      `${report.product} demo — ${when(report.startedAt)}`,
      `Interest: ${r.label} (${r.score}/100)`,
      "",
      r.summary,
      "",
      "Next steps:",
      ...r.nextSteps.map((s) => `• ${s}`),
      ...(report.feedback
        ? [
            "",
            `Prospect feedback: ${report.feedback.rating}/5${report.feedback.tags.length ? ` (${report.feedback.tags.join(", ")})` : ""}`,
            ...(report.feedback.comment ? [`“${report.feedback.comment}”`] : []),
          ]
        : []),
    ].join("\n");
    void navigator.clipboard?.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <>
      <Button variant="secondary" onClick={copySummary}>
        {copied ? "Copied" : "Copy summary"}
      </Button>
      <Button variant="secondary" onClick={() => window.print()}>
        Save as PDF
      </Button>
    </>
  );
}

/**
 * The report itself: headline numbers, timeline, summary, questions, transcript, feedback, next steps.
 * `transcript` replaces the plain transcript (the admin page shows its chat view there).
 */
export function ReportBody({ report, transcript }: { report: CallReport; transcript?: ReactNode }) {
  const r = analyze(report);
  const date = when(report.startedAt);
  const shown = [...new Set(report.shown)];
  // The question that made MetaMate bring someone in: same words, or else the last one asked before the handoff.
  const h = report.handoff;
  const escalatedId = h
    ? (
        r.questions.find((q) => q.text.trim() === h.question.trim()) ??
        r.questions.filter((q) => q.at <= h.requestedAt).at(-1)
      )?.id
    : undefined;
  const isEscalated = (q: { id: number }) => q.id === escalatedId;
  const escalated = r.questions.filter(isEscalated).length;
  const answeredByAi = r.questions.length - escalated;
  const scoreTone = r.label === "Hot" ? "text-human" : r.label === "Warm" ? "text-warning" : "text-muted";

  return (
    <>
      <div className="mt-8">
        <Badge tone="brand" dot>
          Call report by MetaMate
        </Badge>
        <h1 className="mt-3 text-3xl font-semibold tracking-tight">{report.product} live demo</h1>
        <p className="mt-1 text-muted">
          {report.prospect?.name &&
            `${report.prospect.name}${report.prospect.company ? `, ${report.prospect.company}` : ""} · ${report.prospect.email} · `}
          {date} · {r.minutes} min{report.url ? ` · ${report.url}` : ""}
        </p>
      </div>

      {/* Headline numbers */}
      <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-5">
          <div className="text-sm text-muted">Interest</div>
          <div className={cn("mt-1 text-3xl font-semibold", scoreTone)}>{r.label}</div>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-surface-3">
            <div className="bg-brand-gradient h-full rounded-full" style={{ width: `${r.score}%` }} />
          </div>
          <div className="mt-1.5 text-xs text-subtle">{r.score} / 100</div>
        </Card>
        <Stat label="Demo duration" value={`${r.minutes} min`} note={`${shown.length} parts of the product shown`} />
        <Stat
          label="Questions"
          value={r.questions.length}
          note={`${answeredByAi} answered by MetaMate${escalated ? `, ${escalated} by a person` : ""}`}
        />
        <Stat
          label="Human step-ins"
          value={report.handoff?.joinedAt ? "1 handoff" : report.handoff ? "Requested" : "None"}
          note={
            report.handoff?.joinedAt
              ? `${report.handoff.name ?? "Teammate"} (${departmentLabel[report.handoff.department]}) joined at ${clock(report.handoff.joinedAt - report.startedAt)}`
              : report.handoff
                ? `${departmentLabel[report.handoff.department]} didn't join in time`
                : "MetaMate handled it alone"
          }
        />
      </div>

      <Timeline report={report} />

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="flex flex-col gap-6">
          <Section title="Summary">
            <p className="leading-7 text-fg">{r.summary}</p>
          </Section>

          <Section title="What they asked">
            {r.questions.length ? (
              <ol className="flex flex-col gap-2">
                {r.questions.map((q) => (
                  <li key={q.id} className="flex gap-3 rounded-xl bg-surface px-3 py-2.5">
                    <span className="mt-0.5 shrink-0 font-mono text-xs text-subtle">
                      {clock(q.at - report.startedAt)}
                    </span>
                    <span className="flex-1 text-fg">{q.text}</span>
                    {isEscalated(q) ? (
                      <span className="h-fit shrink-0 rounded-full bg-human-soft px-2 py-0.5 text-xs font-medium text-human">
                        Escalated to a person
                      </span>
                    ) : (
                      <span className="h-fit shrink-0 rounded-full bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand-light">
                        Answered by MetaMate
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-muted">No questions this time.</p>
            )}
          </Section>

          {transcript ?? <TranscriptSection report={report} />}
        </div>

        <div className="flex flex-col gap-6">
          <Section title="Their feedback">
            {report.feedback ? (
              <FeedbackCard feedback={report.feedback} />
            ) : (
              <p className="text-sm text-muted">They skipped the feedback after the call.</p>
            )}
          </Section>

          <Section title="Next steps">
            <ul className="flex flex-col gap-2.5">
              {r.nextSteps.map((s) => (
                <li key={s} className="flex gap-2.5 text-sm text-fg">
                  <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border border-line-strong" />
                  {s}
                </li>
              ))}
            </ul>
          </Section>

          <Section title="Topics they cared about">
            {r.topics.length ? (
              <div className="flex flex-wrap gap-2">
                {r.topics.map((t) => (
                  <Badge key={t.name} tone="brand">
                    {t.name} · {t.count}
                  </Badge>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted">Nothing stood out.</p>
            )}
          </Section>

          <Section title="What MetaMate showed">
            {shown.length ? (
              <ol className="flex flex-col gap-1.5 text-sm">
                {shown.map((s, i) => (
                  <li key={s} className="flex items-center gap-2 text-fg">
                    <span className="flex size-5 items-center justify-center rounded-full bg-brand-soft text-[10px] font-semibold text-brand-light">
                      {i + 1}
                    </span>
                    {s}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-sm text-muted">Only the opening page.</p>
            )}
          </Section>

          {report.handoff && (
            <Section title="Handoff">
              <div className="rounded-xl bg-human-soft p-3 text-sm">
                <div className="font-medium text-human">
                  {departmentLabel[report.handoff.department]} at {clock(report.handoff.requestedAt - report.startedAt)}
                </div>
                <p className="mt-1 text-fg">&ldquo;{report.handoff.question}&rdquo;</p>
                <p className="mt-2 text-xs text-muted">
                  {report.handoff.joinedAt
                    ? `${report.handoff.name ?? "Teammate"} joined after ${Math.max(1, Math.round((report.handoff.joinedAt - report.handoff.requestedAt) / 1000))} s`
                    : "Nobody joined before the end"}
                </p>
              </div>
            </Section>
          )}
        </div>
      </div>

      <p className="mt-10 text-center text-xs text-subtle">
        Interest is worked out from the call: questions asked, time spent, buying signals, handoffs and their rating.
      </p>
    </>
  );
}

function TranscriptSection({ report }: { report: CallReport }) {
  const [showAll, setShowAll] = useState(false);
  const transcript = report.lines.filter((l) => l.text.trim());
  const visible = showAll ? transcript : transcript.slice(0, 8);
  return (
    <Section title="Transcript">
      <div className="flex flex-col gap-3">
        {visible.map((l) =>
          l.speaker === "system" ? (
            <div key={l.id} className="text-center text-xs text-subtle">
              — {l.text} · {clock(l.at - report.startedAt)} —
            </div>
          ) : (
            <div key={l.id} className="flex gap-3">
              <span
                className={cn(
                  "w-20 shrink-0 text-sm font-medium",
                  l.speaker === "agent" ? "text-brand-light" : l.speaker === "human" ? "text-human" : "text-fg",
                )}
              >
                {l.speaker === "prospect" ? "Prospect" : l.name}
              </span>
              <span className="text-sm leading-6 text-muted">{l.text}</span>
            </div>
          ),
        )}
      </div>
      {transcript.length > 8 && (
        <button
          type="button"
          onClick={() => setShowAll((s) => !s)}
          className="mt-4 cursor-pointer text-sm font-medium text-brand-light print:hidden"
        >
          {showAll ? "Show less" : `Show all ${transcript.length} lines`}
        </button>
      )}
    </Section>
  );
}

/** The prospect's rating from the end-of-call popup. */
function FeedbackCard({ feedback }: { feedback: NonNullable<CallReport["feedback"]> }) {
  const tone = feedback.rating >= 4 ? "text-success" : feedback.rating <= 2 ? "text-danger" : "text-warning";
  return (
    <div>
      <div className="flex items-center gap-3">
        <span className={cn("text-3xl font-semibold", tone)}>{feedback.rating}</span>
        <span>
          <span className="flex gap-0.5" aria-label={`${feedback.rating} out of 5`}>
            {[1, 2, 3, 4, 5].map((n) => (
              <svg key={n} viewBox="0 0 24 24" className="size-4" aria-hidden="true">
                <path
                  d="M12 3.2l2.6 5.5 6 .8-4.4 4.1 1.1 5.9L12 16.6l-5.3 2.9 1.1-5.9-4.4-4.1 6-.8z"
                  style={{ fill: n <= feedback.rating ? "var(--mm-c2)" : "#dfe3ef" }}
                />
              </svg>
            ))}
          </span>
          <span className="text-xs text-subtle">out of 5</span>
        </span>
      </div>
      {feedback.tags.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {feedback.tags.map((t) => (
            <Badge key={t} tone="brand">
              {t}
            </Badge>
          ))}
        </div>
      )}
      {feedback.comment && (
        <p className="mt-3 rounded-xl bg-surface px-3 py-2.5 text-sm text-fg">&ldquo;{feedback.comment}&rdquo;</p>
      )}
    </div>
  );
}

/** The call on one line: when they asked things, when MetaMate asked for a person, when that person joined. */
function Timeline({ report }: { report: CallReport }) {
  const total = Math.max(1, report.endedAt - report.startedAt);
  const pos = (at: number) => `${Math.min(100, Math.max(0, ((at - report.startedAt) / total) * 100))}%`;
  const asked = report.lines.filter((l) => l.speaker === "prospect");
  const marks: {
    at: number;
    label: string;
    tone: "brand" | "human" | "success" | "muted";
  }[] = [
    { at: report.startedAt, label: "Demo started", tone: "muted" },
    ...(report.handoff
      ? [
          {
            at: report.handoff.requestedAt,
            label: `${departmentLabel[report.handoff.department]} requested`,
            tone: "human" as const,
          },
        ]
      : []),
    ...(report.handoff?.joinedAt
      ? [
          {
            at: report.handoff.joinedAt,
            label: `${report.handoff.name ?? "Teammate"} joined`,
            tone: "success" as const,
          },
        ]
      : []),
    { at: report.endedAt, label: "Call ended", tone: "muted" },
  ];

  return (
    <Card className="mt-6 p-5 break-inside-avoid">
      <h2 className="text-sm font-semibold tracking-wide text-subtle uppercase">Call timeline</h2>
      <div className="relative mx-2 mt-14 mb-12 h-2 rounded-full bg-surface-3">
        <div
          className="bg-brand-gradient absolute inset-y-0 left-0 rounded-full opacity-30"
          style={{ width: "100%" }}
        />
        {asked.map((q) => (
          <span
            key={q.id}
            title={`${clock(q.at - report.startedAt)} · ${q.text}`}
            className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-canvas bg-brand shadow"
            style={{ left: pos(q.at) }}
          />
        ))}
        {marks.map((m, i) => (
          <div
            key={m.label}
            className={cn(
              "absolute flex flex-col",
              i === 0
                ? "items-start"
                : i === marks.length - 1
                  ? "-translate-x-full items-end"
                  : "-translate-x-1/2 items-center",
              i % 2 ? "top-4" : "bottom-4 flex-col-reverse",
            )}
            style={{ left: pos(m.at) }}
          >
            <span
              className={cn(
                "size-2.5 rounded-full",
                m.tone === "human" ? "bg-human" : m.tone === "success" ? "bg-success" : "bg-subtle",
              )}
            />
            <span className="mt-1 mb-1 whitespace-nowrap rounded-md border border-line bg-canvas px-1.5 py-0.5 text-[11px] text-fg shadow-sm">
              <span className="font-mono text-subtle">{clock(m.at - report.startedAt)}</span> {m.label}
            </span>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-4 text-xs text-muted">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-full bg-brand" /> A question (hover to read it)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-full bg-human" /> Handoff
        </span>
      </div>
    </Card>
  );
}

function Stat({ label, value, note }: { label: string; value: string | number; note?: string }) {
  return (
    <Card className="p-5">
      <div className="text-sm text-muted">{label}</div>
      <div className="mt-1 truncate text-3xl font-semibold text-fg">{value}</div>
      {note && <div className="mt-1 text-xs text-subtle">{note}</div>}
    </Card>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card className="p-5 break-inside-avoid">
      <h2 className="mb-3 text-sm font-semibold tracking-wide text-subtle uppercase">{title}</h2>
      {children}
    </Card>
  );
}

function clock(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

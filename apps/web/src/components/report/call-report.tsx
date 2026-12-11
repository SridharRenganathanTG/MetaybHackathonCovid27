"use client";

import { useEffect, useState } from "react";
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
  const [copied, setCopied] = useState(false);
  const [showAll, setShowAll] = useState(false);

  // Saved in this browser when the call ended; otherwise show a sample so the page is never empty.
  useEffect(() => {
    const saved = loadReport(sessionId);
    setSample(!saved);
    setReport(saved ?? sampleReport(sessionId));
  }, [sessionId]);

  if (!report) return <div className="p-10 text-center text-muted">Loading the report…</div>;

  const r = analyze(report);
  const date = new Date(report.startedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
  const shown = [...new Set(report.shown)];
  const transcript = report.lines.filter((l) => l.text.trim());
  const visible = showAll ? transcript : transcript.slice(0, 8);
  const scoreTone = r.label === "Hot" ? "text-human" : r.label === "Warm" ? "text-warning" : "text-muted";

  function copySummary() {
    const text = [
      `${report!.product} demo — ${date}`,
      `Interest: ${r.label} (${r.score}/100)`,
      "",
      r.summary,
      "",
      "Next steps:",
      ...r.nextSteps.map((s) => `• ${s}`),
    ].join("\n");
    void navigator.clipboard?.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="mx-auto max-w-5xl px-6 py-8 print:py-0">
      <header className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Logo />
        <div className="flex gap-2">
          <Button variant="secondary" onClick={copySummary}>
            {copied ? "Copied" : "Copy summary"}
          </Button>
          <Button variant="secondary" onClick={() => window.print()}>
            Save as PDF
          </Button>
          <ButtonLink href="/demo/new">Start another demo</ButtonLink>
        </div>
      </header>

      {sample && (
        <p className="mt-6 rounded-xl border border-warning/30 bg-canvas/80 px-4 py-2 text-sm text-warning print:hidden">
          No saved call was found in this browser, so this is a sample report.
        </p>
      )}

      <div className="mt-8">
        <Badge tone="brand" dot>
          Call report by MetaMate
        </Badge>
        <h1 className="mt-3 text-3xl font-semibold tracking-tight">{report.product} live demo</h1>
        <p className="mt-1 text-muted">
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
        <Stat label="Questions asked" value={r.questions.length} />
        <Stat label="Parts of the product shown" value={shown.length} />
        <Stat
          label="Expert brought in"
          value={report.handoff?.joinedAt ? (report.handoff.name ?? "Yes") : report.handoff ? "Requested" : "No"}
          note={report.handoff ? departmentLabel[report.handoff.department] : undefined}
        />
      </div>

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
                    <span className="text-fg">{q.text}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-muted">No questions this time.</p>
            )}
          </Section>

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
        </div>

        <div className="flex flex-col gap-6">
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
        Interest is worked out from the call: questions asked, time spent, buying signals and handoffs.
      </p>
    </div>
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

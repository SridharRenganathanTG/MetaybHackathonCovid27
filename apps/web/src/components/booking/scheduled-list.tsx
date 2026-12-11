"use client";

import { useEffect, useState } from "react";
import { Logo } from "@/components/brand/logo";
import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { Booking } from "@/lib/demo/scheduling";
import { departmentLabel } from "@/lib/demo/types";

/** Every booked demo, grouped by day: when, who, who owns it, and the links to run it. */
export function ScheduledList() {
  const [list, setList] = useState<Booking[] | null>(null);
  const [now, setNow] = useState(0);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    const load = () =>
      fetch("/api/bookings?view=list")
        .then((r) => r.json())
        .then(setList)
        .catch(() => setList([]));
    void load();
    setNow(Date.now());
    const t = setInterval(() => {
      void load();
      setNow(Date.now());
    }, 15_000);
    return () => clearInterval(t);
  }, []);

  const upcoming = (list ?? []).filter((b) => b.end > now);
  const past = (list ?? []).filter((b) => b.end <= now);
  const byDay = new Map<string, Booking[]>();
  for (const b of upcoming) {
    const day = new Date(b.start).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" });
    byDay.set(day, [...(byDay.get(day) ?? []), b]);
  }

  return (
    <div className="mx-auto max-w-4xl px-6 py-8">
      <div className="flex items-center justify-between">
        <Logo />
        <ButtonLink href="/demo/schedule">Schedule a demo</ButtonLink>
      </div>
      <h1 className="mt-8 text-3xl font-semibold tracking-tight">Scheduled demos</h1>
      <p className="mt-1 text-muted">
        {list === null ? "Loading…" : `${upcoming.length} upcoming${past.length ? ` · ${past.length} finished` : ""}`}
      </p>

      {list !== null && upcoming.length === 0 && (
        <Card className="mt-6 p-8 text-center">
          <p className="text-muted">No demos booked yet.</p>
          <ButtonLink href="/demo/schedule" className="mt-4">
            Book the first one
          </ButtonLink>
        </Card>
      )}

      {[...byDay.entries()].map(([day, items]) => (
        <section key={day} className="mt-8">
          <h2 className="text-sm font-semibold tracking-wide text-subtle uppercase">{day}</h2>
          <div className="mt-3 flex flex-col gap-3">
            {items.map((b) => {
              const live = now >= b.start && now < b.end;
              const demoPath = `/demo/${b.sessionId}?url=${encodeURIComponent(b.productUrl)}&name=${encodeURIComponent(b.productName)}`;
              const joinUrl = `${typeof window === "undefined" ? "" : window.location.origin}/join/${b.sessionId}`;
              return (
                <Card key={b.id} className="flex flex-wrap items-center gap-4 p-4">
                  <div className="w-24 shrink-0">
                    <div className="text-lg font-semibold">
                      {new Date(b.start).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}
                    </div>
                    {live ? (
                      <Badge tone="danger" dot pulse>
                        Now
                      </Badge>
                    ) : (
                      <div className="text-xs text-subtle">30 min</div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">
                      {b.productName} · {b.name}
                      {b.company ? ` (${b.company})` : ""}
                    </div>
                    <div className="mt-0.5 text-sm text-muted">
                      {b.owner ? (
                        <>
                          With <span className="font-medium text-human">{b.owner.name}</span> (
                          {departmentLabel[b.owner.department]})
                        </>
                      ) : (
                        "MetaMate only"
                      )}
                      {b.goal ? ` · wants: ${b.goal}` : ""}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <ButtonLink href={demoPath} size="sm" variant={live ? "primary" : "secondary"}>
                      Open demo room
                    </ButtonLink>
                    {b.owner && (
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(joinUrl);
                          setCopied(b.id);
                          setTimeout(() => setCopied(null), 2000);
                        }}
                        className="cursor-pointer rounded-lg border border-human/30 px-3 py-1.5 text-sm text-human hover:bg-human-soft"
                      >
                        {copied === b.id ? "Copied" : `Copy ${b.owner.name}'s link`}
                      </button>
                    )}
                    <a
                      href={`/api/bookings/${b.id}/ics`}
                      className="rounded-lg px-3 py-1.5 text-sm text-muted hover:bg-surface-2 hover:text-fg"
                    >
                      .ics
                    </a>
                  </div>
                </Card>
              );
            })}
          </div>
        </section>
      ))}

      <p className="mt-10 text-xs text-subtle">Bookings are kept until the server restarts (prototype).</p>
    </div>
  );
}

"use client";

import { useEffect, useState } from "react";
import { Logo } from "@/components/brand/logo";
import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { Booking } from "@/lib/demo/scheduling";
import { departmentLabel } from "@/lib/demo/types";

export function BookingConfirmed({ id }: { id: string }) {
  const [b, setB] = useState<Booking | null | undefined>(undefined);
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
    fetch(`/api/bookings/${encodeURIComponent(id)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then(setB)
      .catch(() => setB(null));
  }, [id]);

  if (b === undefined) return <div className="p-10 text-center text-muted">Loading your booking…</div>;
  if (b === null)
    return (
      <div className="p-10 text-center text-muted">
        Booking not found (bookings reset when the server restarts).{" "}
        <a href="/demo/schedule" className="text-brand-light">
          Book again
        </a>
      </div>
    );

  const when = new Date(b.start).toLocaleString("en-IN", { dateStyle: "full", timeStyle: "short" });
  const demoPath = `/demo/${b.sessionId}?url=${encodeURIComponent(b.productUrl)}&name=${encodeURIComponent(b.productName)}`;

  return (
    <div className="mx-auto max-w-2xl px-6 py-8">
      <Logo />
      <div className="mt-8">
        <Badge tone="success" dot>
          Booked
        </Badge>
      </div>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight">Your {b.productName} demo is booked</h1>
      <p className="mt-1 text-muted">{when}</p>

      <Card className="mt-6 divide-y divide-line">
        <Row
          label="Run by"
          value={b.owner ? `MetaMate, with ${b.owner.name} (${departmentLabel[b.owner.department]})` : "MetaMate"}
        />
        <Row label="For" value={`${b.name}${b.company ? `, ${b.company}` : ""} · ${b.email}`} />
        {b.goal && <Row label="You want to see" value={b.goal} />}
        <Row label="Product" value={b.productUrl} />
      </Card>

      <div className="mt-6 flex flex-wrap gap-3">
        <a
          href={`/api/bookings/${b.id}/ics`}
          className="bg-brand-gradient inline-flex h-11 items-center rounded-xl px-5 font-medium text-white shadow-glow"
        >
          Add to calendar (.ics)
        </a>
        <ButtonLink href={demoPath} variant="secondary" className="h-11">
          Open the demo room
        </ButtonLink>
        <ButtonLink href="/demo/scheduled" variant="ghost" className="h-11">
          All scheduled demos
        </ButtonLink>
      </div>

      {b.owner && (
        <Card className="mt-6 border-human/30 p-5">
          <div className="text-xs font-medium tracking-wide text-human uppercase">For {b.owner.name}</div>
          <p className="mt-1 text-sm text-muted">
            {b.owner.name} owns this demo. Their link opens the brief and joins the same call; MetaMate runs the
            walkthrough and they step in when needed.
          </p>
          <code className="mt-3 block rounded-lg bg-surface-2 px-3 py-2 text-xs break-all">
            {origin}/join/{b.sessionId}
          </code>
        </Card>
      )}

      <p className="mt-8 text-xs text-subtle">
        The calendar invite includes the demo link{b.owner ? ` and ${b.owner.name}'s join link` : ""}. Team calendars
        are simulated in this prototype.
      </p>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-4 px-4 py-3 text-sm">
      <span className="w-32 shrink-0 text-subtle">{label}</span>
      <span className="min-w-0 break-words text-fg">{value}</span>
    </div>
  );
}

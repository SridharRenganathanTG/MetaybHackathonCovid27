"use client";

import { useEffect, useState } from "react";
import { LogoMark } from "@/components/brand/logo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { getMockBrief, type HandoffBrief } from "@/lib/demo/brief";
import { departmentLabel } from "@/lib/demo/types";
import { ExpertCall } from "./expert-call";

type Stage = "brief" | "joining" | "joined" | "left";

export function JoinScreen({ sessionId }: { sessionId: string }) {
  const [brief, setBrief] = useState<HandoffBrief | null>(null);
  const [stage, setStage] = useState<Stage>("brief");
  const [now, setNow] = useState<number | null>(null);
  const [name, setName] = useState("");

  // The real brief, saved when MetaMate asked for a person. Until there is one, show the sample and keep checking.
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      const res = await fetch(`/api/briefs/${encodeURIComponent(sessionId)}`).catch(() => null);
      const real = res?.ok ? ((await res.json()) as HandoffBrief) : null;
      if (stop) return;
      setBrief((b) => real ?? b ?? getMockBrief(sessionId));
      if (real) setName((n) => n || real.member.name);
      else timer = setTimeout(load, 3000);
    };
    void load();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [sessionId]);

  useEffect(() => {
    const first = setTimeout(() => setNow(Date.now()), 0);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, []);

  // Joins the same LiveKit room as the prospect and MetaMate (see ExpertCall).
  function join() {
    setStage("joined");
  }

  if (!brief || now === null) {
    return (
      <div className="flex h-dvh items-center justify-center gap-3 text-muted">
        <span className="size-5 animate-spin rounded-full border-2 border-human/30 border-t-human" />
        Loading the brief…
      </div>
    );
  }

  const live = formatDuration(now - brief.callStartedAt);
  const dept = departmentLabel[brief.member.department];

  if (stage === "joined") {
    return (
      <ExpertCall
        sessionId={sessionId}
        name={name.trim() || brief.member.name}
        prospectName={brief.real ? "Prospect" : brief.prospect.name}
        onLeave={() => setStage("left")}
      />
    );
  }

  if (stage === "left") {
    return (
      <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col items-center justify-center px-5 text-center">
        <LogoMark className="size-10" />
        <h1 className="mt-4 text-xl font-semibold">You left the call</h1>
        <p className="mt-2 text-muted">MetaMate will add your part of the conversation to the call report.</p>
      </div>
    );
  }

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-5 pt-6">
      <TopBar live={live} />

      {!brief.real && (
        <p className="mt-6 rounded-xl border border-warning/30 bg-canvas/80 px-3 py-2 text-xs text-warning">
          MetaMate hasn&apos;t asked for anyone on this call yet, so this is a sample brief. It updates by itself.
        </p>
      )}

      <div className="mt-8">
        <Badge tone="human" dot pulse>
          {dept} needed now
        </Badge>
        <h1 className="mt-3 text-[28px] leading-tight font-semibold tracking-tight">
          {brief.real ? "A prospect needs you on a demo" : `${brief.member.name}, a prospect needs you on a demo`}
        </h1>
        <p className="mt-2 text-muted">
          MetaMate is showing {brief.product ?? "the product"} to{" "}
          {brief.real && brief.prospect.name === "the prospect"
            ? "a prospect"
            : `${brief.prospect.name}${brief.prospect.company ? ` from ${brief.prospect.company}` : ""}`}
          . This question needs a person.
        </p>
      </div>

      <Card className="mt-6 border-human/30 bg-human-soft! p-5">
        <div className="text-xs font-medium tracking-wide text-human uppercase">Their question</div>
        <p className="mt-2 text-lg leading-7 font-medium text-fg">&ldquo;{brief.question}&rdquo;</p>
      </Card>

      <Card className="mt-3 divide-y divide-line">
        {brief.notes && <Row label="MetaMate's notes" value={brief.notes} />}
        {!brief.real && <Row label="Prospect" value={`${brief.prospect.name} · ${brief.prospect.role}`} />}
        {brief.prospect.company && <Row label="Company" value={brief.prospect.company} />}
        {brief.interestedIn && <Row label="Interested in" value={brief.interestedIn} />}
        <Row label="Why you" value={brief.reason} />
        {brief.seen.length > 0 && (
          <div className="px-4 py-3">
            <div className="text-xs text-subtle">Seen so far</div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {brief.seen.map((s) => (
                <Badge key={s} tone="brand">
                  ✓ {s}
                </Badge>
              ))}
            </div>
          </div>
        )}
      </Card>

      <label className="mt-4 block">
        <span className="text-xs text-subtle">Join as</span>
        <input
          value={name || brief.member.name}
          onChange={(e) => setName(e.target.value)}
          maxLength={30}
          className="mt-1 h-11 w-full rounded-xl border border-line-strong bg-canvas px-3 text-fg focus:border-human focus:outline-none"
        />
      </label>

      {/* Join button stays at the bottom of the screen on phones */}
      <div className="sticky bottom-0 mt-auto -mx-5 bg-gradient-to-t from-canvas via-canvas to-canvas/0 px-5 pt-6 pb-6">
        <Button variant="human" size="lg" className="w-full" onClick={join} disabled={stage === "joining"}>
          {stage === "joining" ? (
            <>
              <span className="size-4 animate-spin rounded-full border-2 border-canvas/30 border-t-canvas" />
              Joining…
            </>
          ) : (
            "Join the call"
          )}
        </Button>
        <p className="mt-2 text-center text-xs text-subtle">MetaMate will introduce you when you join.</p>
      </div>
    </div>
  );
}

function TopBar({ live }: { live: string }) {
  return (
    <div className="flex items-center justify-between">
      <div className="flex items-center gap-2">
        <LogoMark />
        <span className="font-semibold">MetaMate</span>
      </div>
      <Badge tone="danger" dot pulse>
        Live {live}
      </Badge>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-4 px-4 py-3">
      <div className="w-24 shrink-0 text-xs leading-5 text-subtle">{label}</div>
      <div className="text-sm text-fg">{value}</div>
    </div>
  );
}

function formatDuration(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

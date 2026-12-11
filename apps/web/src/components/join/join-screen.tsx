"use client";

import { useEffect, useState } from "react";
import { LogoMark } from "@/components/brand/logo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { getMockBrief, type HandoffBrief } from "@/lib/demo/brief";
import { departmentLabel } from "@/lib/demo/types";

type Stage = "brief" | "joining" | "joined" | "left";

export function JoinScreen({ sessionId }: { sessionId: string }) {
  const [brief, setBrief] = useState<HandoffBrief | null>(null);
  const [stage, setStage] = useState<Stage>("brief");
  const [now, setNow] = useState<number | null>(null);
  const [muted, setMuted] = useState(false);

  // Load the brief. Swap the mock for: fetch(`/api/escalations/${sessionId}`)
  useEffect(() => {
    const t = setTimeout(() => setBrief(getMockBrief(sessionId)), 300);
    return () => clearTimeout(t);
  }, [sessionId]);

  useEffect(() => {
    const first = setTimeout(() => setNow(Date.now()), 0);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, []);

  function join() {
    setStage("joining");
    // Later: POST /api/escalations/:sessionId/join, then connect to the LiveKit room with the returned token.
    setTimeout(() => setStage("joined"), 1200);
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
      <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-5 py-6">
        <TopBar live={live} />
        <div className="flex flex-1 flex-col items-center justify-center text-center">
          <div className="relative">
            <span className="absolute -inset-3 animate-ping rounded-full bg-human/20" />
            <div className="relative flex size-24 items-center justify-center rounded-full bg-human-soft text-2xl font-semibold text-human">
              {brief.member.name.slice(0, 2).toUpperCase()}
            </div>
          </div>
          <h1 className="mt-6 text-2xl font-semibold">You&apos;re on the call</h1>
          <p className="mt-2 text-muted">
            MetaMate is introducing you to {brief.prospect.name}. It will keep driving the screen if you ask.
          </p>
          <Card className="mt-6 w-full p-4 text-left">
            <div className="text-xs font-medium tracking-wide text-subtle uppercase">Their question</div>
            <p className="mt-1 text-fg">&ldquo;{brief.question}&rdquo;</p>
          </Card>
        </div>
        <div className="flex gap-3">
          <Button variant="secondary" size="lg" className="flex-1" onClick={() => setMuted((m) => !m)}>
            {muted ? "Unmute" : "Mute"}
          </Button>
          <Button variant="danger" size="lg" className="flex-1" onClick={() => setStage("left")}>
            Leave
          </Button>
        </div>
      </div>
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

      <div className="mt-8">
        <Badge tone="human" dot pulse>
          {dept} needed now
        </Badge>
        <h1 className="mt-3 text-[28px] leading-tight font-semibold tracking-tight">
          {brief.member.name}, a prospect needs you on a demo
        </h1>
        <p className="mt-2 text-muted">
          MetaMate is showing StockPilot to {brief.prospect.name} from {brief.prospect.company}. This question needs
          a person.
        </p>
      </div>

      <Card className="mt-6 border-human/30 bg-human-soft! p-5">
        <div className="text-xs font-medium tracking-wide text-human uppercase">Their question</div>
        <p className="mt-2 text-lg leading-7 font-medium text-fg">&ldquo;{brief.question}&rdquo;</p>
      </Card>

      <Card className="mt-3 divide-y divide-line">
        <Row label="Prospect" value={`${brief.prospect.name} · ${brief.prospect.role}`} />
        <Row label="Company" value={brief.prospect.company} />
        <Row label="Interested in" value={brief.interestedIn} />
        <Row label="Why you" value={brief.reason} />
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
      </Card>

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

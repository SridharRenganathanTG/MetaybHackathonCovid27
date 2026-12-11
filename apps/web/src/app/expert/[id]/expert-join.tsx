"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Room } from "livekit-client";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

/**
 * The expert's side of a handoff: read the evidence-backed briefing, then join the same LiveKit room as
 * MetaMate and the prospect with camera and microphone. "Joined" is shown only once LiveKit has connected
 * this browser to the room; MetaMate goes quiet when the agent sees this participant arrive.
 */

type Escalation = {
  escalationId: string;
  room: string;
  department: string;
  reason: string;
  question: string;
  briefing: string;
  evidence: { product: string | null; shown: string[]; onScreen: string | null };
  status: string;
  createdAt: number;
};

type Phase = "loading" | "ready" | "joining" | "joined" | "handed_back" | "left" | "error";

export function ExpertJoin({ escalationId }: { escalationId: string }) {
  const [escalation, setEscalation] = useState<Escalation | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [prospectHere, setProspectHere] = useState(false);
  const roomRef = useRef<Room | null>(null);
  const keyRef = useRef<string | null>(null);
  const screenRef = useRef<HTMLVideoElement>(null);
  const selfRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLDivElement>(null);

  // The key travels in the #fragment, so it never reaches a server log; it is sent only as a header.
  useEffect(() => {
    const k = new URLSearchParams(window.location.hash.slice(1)).get("key");
    keyRef.current = k;
    void (async () => {
      if (!k) throw new Error("This link has no access key. Ask for the full join link.");
      const res = await fetch(`/api/expert/${escalationId}`, { headers: { "x-expert-key": k } });
      const body = (await res.json().catch(() => ({}))) as Escalation & { error?: string };
      if (!res.ok) {
        setPhase("error");
        setError(body.error ?? `Could not load the briefing (HTTP ${res.status})`);
        return;
      }
      setEscalation(body);
      setName(`${label(body.department)} expert`);
      setPhase("ready");
    })().catch((err: Error) => {
      setPhase("error");
      setError(err.message);
    });
  }, [escalationId]);

  useEffect(() => () => void roomRef.current?.disconnect(), []);

  const join = useCallback(async () => {
    const key = keyRef.current;
    if (!escalation || !key) return;
    setPhase("joining");
    setError(null);
    try {
      const { Room, RoomEvent, Track } = await import("livekit-client");
      const res = await fetch(
        `/api/token?${new URLSearchParams({ room: escalation.room, name: name.trim() || "Expert", expert: escalation.escalationId })}`,
        { headers: { "x-expert-key": key } },
      );
      const body = (await res.json().catch(() => ({}))) as { token?: string; serverUrl?: string; error?: string };
      if (!res.ok || !body.token || !body.serverUrl) throw new Error(body.error ?? `Token refused (HTTP ${res.status})`);

      const room = new Room({ adaptiveStream: true, dynacast: true });
      roomRef.current = room;
      const prospects = () => [...room.remoteParticipants.values()].some((p) => p.identity.startsWith("prospect-"));
      room.on(RoomEvent.TrackSubscribed, (track, publication) => {
        if (publication.source === Track.Source.ScreenShare && screenRef.current) track.attach(screenRef.current);
        if (track.kind === Track.Kind.Audio) audioRef.current?.appendChild(track.attach());
      });
      room.on(RoomEvent.TrackUnsubscribed, (track) => track.detach().forEach((el) => el !== screenRef.current && el.remove()));
      room.on(RoomEvent.ParticipantConnected, () => setProspectHere(prospects()));
      room.on(RoomEvent.ParticipantDisconnected, () => setProspectHere(prospects()));
      room.on(RoomEvent.Disconnected, () => setPhase((p) => (p === "handed_back" ? p : "left")));

      await room.connect(body.serverUrl, body.token, { autoSubscribe: true });
      await room.localParticipant.enableCameraAndMicrophone();
      const camera = room.localParticipant.getTrackPublication(Track.Source.Camera)?.track;
      if (camera && selfRef.current) camera.attach(selfRef.current);
      setProspectHere(prospects());
      // Connected and publishing, as LiveKit reports it: only now does this page say "joined".
      setPhase("joined");
    } catch (err) {
      void roomRef.current?.disconnect();
      roomRef.current = null;
      setPhase("ready");
      setError((err as Error).message);
    }
  }, [escalation, name]);

  const handBack = useCallback(async () => {
    const key = keyRef.current;
    if (!key) return;
    const res = await fetch(`/api/expert/${escalationId}/handback`, { method: "POST", headers: { "x-expert-key": key } });
    if (!res.ok) return setError(`Could not hand back (HTTP ${res.status})`);
    setPhase("handed_back");
    await roomRef.current?.localParticipant.setMicrophoneEnabled(false);
    await roomRef.current?.localParticipant.setCameraEnabled(false);
  }, [escalationId]);

  const leave = useCallback(() => {
    void roomRef.current?.disconnect();
    roomRef.current = null;
    setPhase("left");
  }, []);

  return (
    <main className="mx-auto flex min-h-screen max-w-6xl flex-col gap-6 p-6 text-fg">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm text-muted">MetaMate · Expert handoff</p>
          <h1 className="text-2xl font-semibold">
            {escalation ? `${label(escalation.department)} question${escalation.evidence.product ? ` about ${escalation.evidence.product}` : ""}` : "Join a demo call"}
          </h1>
        </div>
        <StatusPill phase={phase} />
      </header>

      {error && <p className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm">{error}</p>}

      {escalation && (
        <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_320px]">
          <section className="flex flex-col gap-4">
            <div className="relative aspect-video overflow-hidden rounded-xl border border-line bg-surface">
              <video ref={screenRef} autoPlay playsInline muted className="size-full object-contain" />
              {phase !== "joined" && phase !== "handed_back" && (
                <p className="absolute inset-0 flex items-center justify-center text-sm text-muted">
                  MetaMate&apos;s screen appears here once you join.
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {(phase === "ready" || phase === "joining") && (
                <>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={40}
                    aria-label="Your name, as the prospect sees it"
                    className="h-10 rounded-lg border border-line-strong bg-surface-2 px-3 text-sm"
                  />
                  <Button variant="human" onClick={join} disabled={phase === "joining"}>
                    {phase === "joining" ? "Connecting…" : "Join with camera and microphone"}
                  </Button>
                </>
              )}
              {phase === "joined" && (
                <>
                  <Button variant="secondary" onClick={handBack}>
                    Hand back to MetaMate
                  </Button>
                  <Button variant="danger" onClick={leave}>
                    Leave call
                  </Button>
                  <span className="text-sm text-muted">
                    {prospectHere ? "The prospect can hear you." : "The prospect's microphone is not connected yet."}
                  </span>
                </>
              )}
              {phase === "handed_back" && (
                <>
                  <span className="text-sm text-muted">MetaMate has the floor again. Your camera and microphone are off.</span>
                  <Button variant="danger" onClick={leave}>
                    Leave call
                  </Button>
                </>
              )}
            </div>
            <div ref={audioRef} hidden />
          </section>

          <aside className="flex flex-col gap-4">
            <Card className="p-4">
              <h2 className="mb-2 text-sm font-semibold text-muted">The prospect asked</h2>
              <p className="text-base">&ldquo;{escalation.question || escalation.reason}&rdquo;</p>
            </Card>
            <Card className="flex flex-col gap-3 p-4 text-sm">
              <h2 className="font-semibold text-muted">Briefing from MetaMate</h2>
              <p>{escalation.briefing}</p>
              <p className="text-muted">Reason: {escalation.reason}</p>
            </Card>
            <Card className="flex flex-col gap-2 p-4 text-sm">
              <h2 className="font-semibold text-muted">Verified in this demo</h2>
              {escalation.evidence.shown.length ? (
                <ul className="list-disc pl-5">
                  {escalation.evidence.shown.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted">Nothing was shown on screen before the escalation.</p>
              )}
              {escalation.evidence.onScreen && <p className="text-muted">On screen now: {escalation.evidence.onScreen}</p>}
            </Card>
            <div className="overflow-hidden rounded-xl border border-line bg-surface">
              <video ref={selfRef} autoPlay playsInline muted className="aspect-video w-full object-cover" />
            </div>
          </aside>
        </div>
      )}
    </main>
  );
}

function StatusPill({ phase }: { phase: Phase }) {
  const text: Record<Phase, string> = {
    loading: "Loading briefing…",
    ready: "Not in the call",
    joining: "Connecting…",
    joined: "In the call",
    handed_back: "Handed back to MetaMate",
    left: "Left the call",
    error: "Unavailable",
  };
  return <span className="rounded-full border border-line px-3 py-1 text-sm">{text[phase]}</span>;
}

const label = (department: string) => {
  const d = department.replace(/_/g, " ");
  return d.charAt(0).toUpperCase() + d.slice(1);
};

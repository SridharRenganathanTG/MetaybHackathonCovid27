"use client";

import { useEffect, useRef, useState } from "react";
import type { Room } from "livekit-client";
import { LogoMark } from "@/components/brand/logo";
import { CameraIcon, MicIcon, PhoneDownIcon } from "@/components/call/icons";
import { RoundButton, Tile } from "@/components/call/call-panel";
import { roomFor } from "@/lib/demo/agent";

/**
 * The expert's side of the call: MetaMate's screen (what the prospect is looking at), the prospect's camera,
 * their own camera, and mic / camera / leave. Same LiveKit room as the prospect and MetaMate.
 */
export function ExpertCall({
  sessionId,
  name,
  prospectName,
  onLeave,
  startMic = true,
  startCam = true,
}: {
  sessionId: string;
  name: string;
  prospectName: string;
  onLeave: () => void;
  /** Chosen on the join screen */
  startMic?: boolean;
  startCam?: boolean;
}) {
  const [state, setState] = useState<"connecting" | "live" | "error">("connecting");
  const [error, setError] = useState("");
  const [screen, setScreen] = useState<MediaStream | null>(null);
  const [prospectCam, setProspectCam] = useState<MediaStream | null>(null);
  const [prospectHere, setProspectHere] = useState(false);
  const [prospectSpeaking, setProspectSpeaking] = useState(false);
  const [selfCam, setSelfCam] = useState<MediaStream | null>(null);
  const [micOn, setMicOn] = useState(startMic);
  const [camOn, setCamOn] = useState(startCam);
  const [sharing, setSharing] = useState(false);
  const roomRef = useRef<Room | null>(null);
  const screenRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (screenRef.current) screenRef.current.srcObject = screen;
  }, [screen]);

  useEffect(() => {
    let cancelled = false;
    const audio: HTMLMediaElement[] = [];
    let room: Room | null = null;

    (async () => {
      try {
        const { Room, RoomEvent, Track } = await import("livekit-client");
        // The team's invite carries #expert=<escalationId>&key=<key> (from the agent). Only with it may this
        // page publish camera and microphone; /api/token checks the key with the agent. The fragment never
        // reaches a server log; the key travels as a header. Without it the call is watch-only.
        const hash = new URLSearchParams(window.location.hash.slice(1));
        const expert = hash.get("expert");
        const key = hash.get("key");
        const auth = expert && key ? { expert, key } : null;
        const res = await fetch(
          `/api/token?${new URLSearchParams({ room: roomFor(sessionId), name, ...(auth ? { expert: auth.expert } : {}) })}`,
          auth ? { headers: { "x-expert-key": auth.key } } : undefined,
        );
        const body = (await res.json().catch(() => ({}))) as {
          token?: string;
          serverUrl?: string;
          error?: string;
        };
        if (!res.ok || !body.token || !body.serverUrl)
          throw new Error(body.error ?? `Token failed (HTTP ${res.status})`);
        if (cancelled) return;

        room = new Room({ adaptiveStream: true, dynacast: true });
        roomRef.current = room;
        // Stopped from the browser's own "Stop sharing" bar
        room.on(RoomEvent.LocalTrackUnpublished, (pub) => {
          if (pub.source === Track.Source.ScreenShare) setSharing(false);
        });
        const isProspect = (p: { name?: string; identity: string }) => /^Prospect$/i.test(p.name ?? p.identity);

        room.on(RoomEvent.TrackSubscribed, (track, pub, participant) => {
          if (track.kind === Track.Kind.Video) {
            const stream = new MediaStream([track.mediaStreamTrack]);
            if (pub.source === Track.Source.ScreenShare) setScreen(stream);
            else if (isProspect(participant)) setProspectCam(stream);
          } else if (track.kind === Track.Kind.Audio) {
            const el = track.attach();
            el.style.display = "none";
            document.body.appendChild(el);
            audio.push(el);
          }
        });
        room.on(RoomEvent.TrackUnsubscribed, (track, pub, participant) => {
          if (track.kind === Track.Kind.Audio) return void track.detach().forEach((el) => el.remove());
          if (pub.source === Track.Source.ScreenShare) setScreen(null);
          else if (isProspect(participant)) setProspectCam(null);
        });
        room.on(RoomEvent.ParticipantConnected, (p) => isProspect(p) && setProspectHere(true));
        room.on(RoomEvent.ParticipantDisconnected, (p) => isProspect(p) && setProspectHere(false));
        room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => setProspectSpeaking(speakers.some(isProspect)));

        await room.connect(body.serverUrl, body.token, { autoSubscribe: true });
        if (cancelled) return void room.disconnect();
        setProspectHere([...room.remoteParticipants.values()].some(isProspect));
        setState("live");

        if (!auth) {
          // A plain /join link: watch and listen only.
          setMicOn(false);
          setCamOn(false);
          setError("This link is watch-only. Use the invite link from your email to speak in the call.");
          return;
        }
        if (startMic) {
          await room.localParticipant.setMicrophoneEnabled(true, {
            echoCancellation: true,
            noiseSuppression: true,
          });
        }
        if (startCam) {
          const cam = await room.localParticipant
            .setCameraEnabled(true, { resolution: { width: 640, height: 360 } })
            .catch(() => undefined);
          if (cam?.track) setSelfCam(new MediaStream([cam.track.mediaStreamTrack]));
          else setCamOn(false);
        }
      } catch (err) {
        if (cancelled) return;
        setError((err as Error).message);
        setState("error");
      }
    })();

    return () => {
      cancelled = true;
      audio.forEach((el) => el.remove());
      void room?.disconnect();
      roomRef.current = null;
    };
  }, [sessionId, name]);

  async function toggleMic() {
    const next = !micOn;
    setMicOn(next);
    await roomRef.current?.localParticipant.setMicrophoneEnabled(next).catch(() => setMicOn(!next));
  }

  /** Share this teammate's own screen: it replaces MetaMate's browser on the prospect's stage until stopped. */
  async function toggleShare() {
    const next = !sharing;
    try {
      await roomRef.current?.localParticipant.setScreenShareEnabled(next, {
        audio: false,
        selfBrowserSurface: "exclude", // don't offer this call tab itself (it would mirror endlessly)
        surfaceSwitching: "include", // let them switch tabs without stopping
        contentHint: "detail", // keep text sharp rather than smooth motion
      });
      setSharing(next);
    } catch {
      setSharing(false); // cancelled the browser's picker, or not allowed
    }
  }

  async function toggleCam() {
    const next = !camOn;
    try {
      const pub = await roomRef.current?.localParticipant.setCameraEnabled(next);
      setSelfCam(next && pub?.track ? new MediaStream([pub.track.mediaStreamTrack]) : null);
      setCamOn(next);
    } catch {
      setCamOn(false);
    }
  }

  function leave() {
    void roomRef.current?.disconnect();
    onLeave();
  }

  return (
    <div className="flex h-dvh flex-col gap-4 p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <LogoMark className="size-6" />
          <span className="font-semibold">
            Live with {prospectName}
            <span className="ml-2 text-sm font-normal text-muted">
              {state === "connecting"
                ? "Connecting…"
                : state === "error"
                  ? "Couldn't connect"
                  : prospectHere
                    ? "They can see and hear you"
                    : "Waiting for them…"}
            </span>
          </span>
        </div>
      </div>

      {state === "error" && (
        <p className="rounded-xl border border-danger/30 bg-canvas p-3 text-sm text-danger">
          Couldn&apos;t join the call: {error}
        </p>
      )}
      {state === "live" && error && (
        <p className="rounded-xl border border-line bg-canvas p-3 text-sm text-muted">{error}</p>
      )}

      <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[1fr_20rem]">
        {/* What the prospect is looking at: MetaMate's screen */}
        <div className="relative flex min-h-0 items-center justify-center overflow-hidden rounded-2xl border border-line bg-surface-2 shadow-panel">
          {screen ? (
            <video ref={screenRef} autoPlay playsInline muted className="h-full w-full object-contain" />
          ) : (
            <p className="text-sm text-muted">MetaMate&apos;s screen will show here</p>
          )}
          <span className="absolute top-3 left-3 rounded-full bg-black/55 px-2 py-0.5 text-xs text-white">
            {sharing ? "The prospect now sees your screen" : "Product demo by MetaMate"}
          </span>
        </div>

        <div className="flex flex-col gap-3">
          <Tile
            stream={prospectCam}
            label={prospectName}
            initials={prospectName.slice(0, 2).toUpperCase()}
            speaking={prospectSpeaking}
            tone="brand"
          />
          <Tile
            stream={camOn ? selfCam : null}
            label={`You · ${name}`}
            initials={name.slice(0, 2).toUpperCase()}
            mirrored
            muted={!micOn}
            tone="human"
          />
          <div className="flex items-center justify-center gap-3">
            <RoundButton on={micOn} onClick={() => void toggleMic()} title={micOn ? "Mute" : "Unmute"}>
              <MicIcon off={!micOn} className="size-5" />
            </RoundButton>
            <RoundButton on={camOn} onClick={() => void toggleCam()} title={camOn ? "Camera off" : "Camera on"}>
              <CameraIcon off={!camOn} className="size-5" />
            </RoundButton>
            <button
              type="button"
              onClick={() => void toggleShare()}
              disabled={state !== "live"}
              title={sharing ? "Stop sharing your screen" : "Share your screen with the prospect"}
              className={
                sharing
                  ? "flex h-12 cursor-pointer items-center gap-2 rounded-full bg-human px-4 text-sm font-medium text-white shadow-panel"
                  : "flex h-12 cursor-pointer items-center gap-2 rounded-full border border-line bg-canvas px-4 text-sm font-medium text-fg shadow-panel hover:bg-surface-2 disabled:opacity-40"
              }
            >
              <svg
                viewBox="0 0 24 24"
                className="size-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="4" width="18" height="12" rx="2" />
                <path d="M8 20h8M12 16v4M12 13V7M9 10l3-3 3 3" />
              </svg>
              {sharing ? "Stop sharing" : "Share screen"}
            </button>
            <button
              type="button"
              onClick={leave}
              title="Leave the call"
              className="flex h-12 cursor-pointer items-center gap-2 rounded-full bg-danger px-5 text-sm font-medium text-white shadow-panel hover:bg-danger/90"
            >
              <PhoneDownIcon className="size-5" />
              Leave
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

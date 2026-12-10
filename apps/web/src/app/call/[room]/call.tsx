"use client";

import "@livekit/components-styles";
import { LiveKitRoom, VideoConference } from "@livekit/components-react";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";

type Session = { token: string; serverUrl: string };

export function Call() {
  const { room } = useParams<{ room: string }>();
  const router = useRouter();
  const [name, setName] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState("");

  async function join(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const res = await fetch(
      `/api/token?${new URLSearchParams({ room, name })}`,
    );
    const body = await res.json();
    if (!res.ok) return setError(body.error ?? "Could not join");
    setSession(body);
  }

  if (session) {
    return (
      <div data-lk-theme="default" className="h-screen">
        <LiveKitRoom
          token={session.token}
          serverUrl={session.serverUrl}
          connect
          video
          audio
          onDisconnected={() => router.push("/")}
          onMediaDeviceFailure={(_failure, kind) =>
            alert(
              `Could not access your ${kind ?? "camera/microphone"}. ` +
                "Allow it in the browser and in Windows Settings › Privacy & security.",
            )
          }
        >
          <VideoConference />
        </LiveKitRoom>
      </div>
    );
  }

  return (
    <main className="flex flex-1 items-center justify-center p-8">
      <form onSubmit={join} className="flex w-full max-w-sm flex-col gap-4">
        <h1 className="text-2xl font-semibold">Join call: {room}</h1>
        <p className="text-sm text-zinc-500 break-all">
          Share this link to invite others to this call.
        </p>
        <input
          autoFocus
          required
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Your name"
          className="rounded border border-zinc-300 px-3 py-2"
        />
        <button className="rounded bg-black px-4 py-2 text-white">Join</button>
        {error && <p className="text-sm text-red-600">{error}</p>}
      </form>
    </main>
  );
}

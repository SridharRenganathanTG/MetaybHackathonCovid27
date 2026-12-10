"use client";

import { useRouter } from "next/navigation";

export default function Home() {
  const router = useRouter();

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-6 p-8">
      <h1 className="text-3xl font-semibold">MetaMate</h1>
      <button
        onClick={() => router.push(`/call/${crypto.randomUUID()}`)}
        className="rounded-full bg-black px-6 py-3 text-white"
      >
        Start a call
      </button>
    </main>
  );
}

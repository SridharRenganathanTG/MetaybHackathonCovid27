"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { spButton, StockPilotLogo } from "@/components/stockpilot/shell";

/** Demo sign-in: any password works. The demo account is filled in already. */
export default function StockPilotLogin() {
  const router = useRouter();
  const [email, setEmail] = useState("demo@stockpilot.app");
  const [password, setPassword] = useState("demo1234");
  const [busy, setBusy] = useState(false);

  function signIn(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setTimeout(() => router.push("/stockpilot/dashboard"), 500);
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-slate-50 p-6 text-slate-900">
      <form onSubmit={signIn} className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <StockPilotLogo />
        <h1 className="mt-6 text-xl font-semibold">Sign in to your workspace</h1>
        <p className="mt-1 text-sm text-slate-500">Inventory and ordering for every store.</p>

        <label className="mt-6 block text-sm font-medium text-slate-700" htmlFor="email">
          Email
        </label>
        <input
          id="email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
        />

        <label className="mt-4 block text-sm font-medium text-slate-700" htmlFor="password">
          Password
        </label>
        <input
          id="password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
        />

        <button type="submit" disabled={busy} className={`${spButton.primary} mt-6 w-full justify-center`}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
        <p className="mt-4 text-center text-xs text-slate-400">Demo account · sample data only</p>
      </form>
    </div>
  );
}

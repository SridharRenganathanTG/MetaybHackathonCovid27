import Link from "next/link";
import type { ReactNode } from "react";
import { LogoMark } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";

/** Header with the logo and a logout button around admin content. */
export function AdminShell({ children }: { children: ReactNode }) {
  return (
    <div className="bg-aurora min-h-dvh p-6">
      <div className="mx-auto flex max-w-7xl flex-col gap-5">
        <header className="flex items-center justify-between gap-4">
          <Link href="/admin" className="flex items-center gap-3">
            <LogoMark className="size-8" />
            <span className="text-lg font-semibold text-fg">MetaMate admin</span>
          </Link>
          <form method="post" action="/api/admin/logout">
            <Button type="submit" variant="secondary" size="sm">
              Log out
            </Button>
          </form>
        </header>
        {children}
      </div>
    </div>
  );
}

export function LoginForm({ wrong }: { wrong?: boolean }) {
  return (
    <div className="bg-aurora flex min-h-dvh items-center justify-center p-6">
      <form
        method="post"
        action="/api/admin/login"
        className="flex w-full max-w-sm flex-col gap-4 rounded-2xl border border-line bg-surface-2 p-6 shadow-panel"
      >
        <LogoMark className="size-10" />
        <div>
          <h1 className="text-lg font-semibold text-fg">MetaMate admin</h1>
          <p className="text-sm text-muted">Sign in to see clients, schedules and demos.</p>
        </div>
        {wrong && <p className="text-sm text-danger">Wrong username or password. Try again.</p>}
        <label className="text-xs text-subtle">
          Username
          <input
            name="username"
            required
            autoFocus
            autoComplete="username"
            className="mt-1 h-11 w-full rounded-xl border border-line-strong bg-canvas px-3 text-fg focus:border-brand focus:outline-none"
          />
        </label>
        <label className="text-xs text-subtle">
          Password
          <input
            name="password"
            type="password"
            required
            autoComplete="current-password"
            className="mt-1 h-11 w-full rounded-xl border border-line-strong bg-canvas px-3 text-fg focus:border-brand focus:outline-none"
          />
        </label>
        <Button type="submit" size="lg" className="w-full">
          Sign in
        </Button>
      </form>
    </div>
  );
}

/** A 1-5 rating as colored text plus stars, e.g. "4 ★★★★☆". */
export function Rating({ value }: { value: number }) {
  const tone = value >= 4 ? "text-success" : value <= 2 ? "text-danger" : "text-warning";
  return (
    // Low ratings shake once so they get looked at.
    <span
      className={value <= 2 ? "mm-shake inline-block rounded-md px-1 whitespace-nowrap" : "whitespace-nowrap"}
      aria-label={`${value} out of 5`}
    >
      <span className={`font-semibold ${tone}`}>{value}</span>{" "}
      <span className="tracking-tight text-brand" aria-hidden="true">
        {"★".repeat(value)}
        <span className="text-line-strong">{"★".repeat(5 - value)}</span>
      </span>
    </span>
  );
}

/** Shimmering placeholder of the dashboard (tiles, a chart row, a table) while the first data loads. */
export function AdminSkeleton() {
  const block = "mm-skel rounded-2xl";
  return (
    <AdminShell>
      <div className={`${block} h-11 w-full max-w-xl`} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className={`${block} h-32`} />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className={`${block} h-72 lg:col-span-2`} />
        <div className={`${block} h-72`} />
      </div>
      <div className={`${block} h-64`} />
      <span className="sr-only">Loading…</span>
    </AdminShell>
  );
}

export function Loading() {
  return (
    <div className="flex h-dvh items-center justify-center gap-3 text-muted">
      <span className="size-5 animate-spin rounded-full border-2 border-brand/30 border-t-brand" />
      Loading…
    </div>
  );
}

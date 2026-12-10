"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

const nav = [
  { href: "/stockpilot/dashboard", label: "Dashboard", icon: "M3 13h8V3H3zm10 8h8V11h-8zM3 21h8v-6H3zm10-18v6h8V3z" },
  { href: "/stockpilot/products", label: "Products", icon: "M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8" },
  { href: "/stockpilot/orders", label: "Orders", icon: "M6 2h12l2 4v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6zM4 6h16M9 11h6M9 15h6" },
  { href: "/stockpilot/reports", label: "Reports", icon: "M4 20V10M10 20V4M16 20v-7M22 20H2" },
  { href: "/stockpilot/billing", label: "Plans", icon: "M2 7h20v12H2zM2 11h20M6 15h4" },
];

export function StockPilotLogo() {
  return (
    <span className="flex items-center gap-2">
      <span className="flex size-8 items-center justify-center rounded-lg bg-emerald-600 text-white">
        <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
          <path d="M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8" />
        </svg>
      </span>
      <span className="text-lg font-semibold tracking-tight text-slate-900">StockPilot</span>
    </span>
  );
}

/** StockPilot's own app frame: sidebar + top bar. Deliberately not MetaMate's look: it's the product being demoed. */
export function StockPilotShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();

  return (
    <div className="flex min-h-dvh bg-slate-50 text-slate-900">
      <aside className="flex w-60 shrink-0 flex-col border-r border-slate-200 bg-white px-3 py-4">
        <div className="px-2">
          <StockPilotLogo />
        </div>
        <nav aria-label="Main" className="mt-8 flex flex-col gap-1">
          {nav.map((item) => {
            const active = pathname?.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition",
                  active ? "bg-emerald-50 text-emerald-700" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900",
                )}
              >
                <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={item.icon} />
                </svg>
                {item.label}
              </Link>
            );
          })}
        </nav>
        <div className="mt-auto rounded-lg border border-slate-200 p-3">
          <div className="text-xs text-slate-500">Workspace</div>
          <div className="text-sm font-medium">Kaveri Retail · 5 stores</div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 items-center justify-between border-b border-slate-200 bg-white px-8">
          <div className="text-sm text-slate-500">Thursday, 11 December 2026</div>
          <div className="flex items-center gap-3">
            <span className="text-sm text-slate-600">Arun Kumar</span>
            <span className="flex size-8 items-center justify-center rounded-full bg-emerald-100 text-xs font-semibold text-emerald-700">
              AK
            </span>
          </div>
        </header>
        <main className="flex-1 p-8">{children}</main>
      </div>
    </div>
  );
}

export function PageTitle({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return (
    <div className="mb-6 flex items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

export function Panel({ title, children, className }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-xl border border-slate-200 bg-white p-5 shadow-sm", className)}>
      {title && <h2 className="mb-4 text-sm font-semibold text-slate-700">{title}</h2>}
      {children}
    </section>
  );
}

export function StatusPill({ tone, children }: { tone: "green" | "amber" | "blue" | "slate"; children: ReactNode }) {
  const tones = {
    green: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
    amber: "bg-amber-50 text-amber-800 ring-amber-600/25",
    blue: "bg-sky-50 text-sky-700 ring-sky-600/20",
    slate: "bg-slate-100 text-slate-700 ring-slate-500/20",
  };
  return <span className={cn("inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1", tones[tone])}>{children}</span>;
}

export const spButton = {
  primary:
    "inline-flex cursor-pointer items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50",
  secondary:
    "inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50",
};

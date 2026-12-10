"use client";

import { useState } from "react";
import { PageTitle, Panel } from "@/components/stockpilot/shell";
import { salesByStore } from "@/lib/stockpilot/data";
import { cn } from "@/lib/cn";

type Period = "week" | "month";

export default function Reports() {
  const [period, setPeriod] = useState<Period>("week");
  const rows = salesByStore[period];
  const max = Math.max(...rows.map((r) => r.value));
  const total = rows.reduce((s, r) => s + r.value, 0);
  const best = rows[0];

  return (
    <>
      <PageTitle
        title="Sales by store"
        subtitle="Compare your stores and spot the weakest one early."
        action={
          <div role="group" aria-label="Period" className="flex rounded-lg border border-slate-300 bg-white p-0.5">
            {(["week", "month"] as const).map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={period === p}
                onClick={() => setPeriod(p)}
                className={cn(
                  "cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium",
                  period === p ? "bg-emerald-600 text-white" : "text-slate-600 hover:bg-slate-100",
                )}
              >
                {p === "week" ? "This week" : "This month"}
              </button>
            ))}
          </div>
        }
      />

      <div className="grid gap-4 xl:grid-cols-[1.6fr_1fr]">
        <Panel title={`Sales, ₹ thousands (${period === "week" ? "this week" : "this month"})`}>
          <ul className="space-y-4">
            {rows.map((r) => (
              <li key={r.store} className="flex items-center gap-4 text-sm">
                <span className="w-36 shrink-0 text-slate-600">{r.store}</span>
                <div className="h-4 flex-1 rounded-full bg-slate-100">
                  <div className="h-4 rounded-full bg-emerald-500" style={{ width: `${(r.value / max) * 100}%` }} />
                </div>
                <span className="w-16 text-right font-medium">{r.value.toLocaleString("en-IN")}</span>
              </li>
            ))}
          </ul>
        </Panel>

        <div className="space-y-4">
          <Panel>
            <div className="text-sm text-slate-500">Total sales</div>
            <div className="mt-1 text-3xl font-semibold">₹{(total / 100).toFixed(1)}L</div>
          </Panel>
          <Panel>
            <div className="text-sm text-slate-500">Best store</div>
            <div className="mt-1 text-xl font-semibold">{best.store}</div>
            <div className="mt-1 text-xs text-slate-400">₹{best.value.toLocaleString("en-IN")}k in sales</div>
          </Panel>
        </div>
      </div>
    </>
  );
}

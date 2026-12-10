"use client";

import Link from "next/link";
import { PageTitle, Panel, spButton, StatusPill } from "@/components/stockpilot/shell";
import { useStockPilot } from "@/components/stockpilot/store";
import { dailySales, formatRupees, isLow } from "@/lib/stockpilot/data";

export default function Dashboard() {
  const { products, orders } = useStockPilot();
  const low = products.filter(isLow);
  const stockValue = products.reduce((sum, p) => sum + p.stock * p.price, 0);
  const openOrders = orders.filter((o) => o.status !== "Received").length;
  const weekSales = dailySales.reduce((s, d) => s + d.value, 0);
  const maxDay = Math.max(...dailySales.map((d) => d.value));

  const kpis = [
    { label: "Stock value", value: formatRupees(stockValue), note: "Across 5 stores" },
    { label: "Low-stock items", value: String(low.length), note: "Below their reorder level", warn: low.length > 0 },
    { label: "Open purchase orders", value: String(openOrders), note: "Draft or sent" },
    { label: "Sales this week", value: `₹${(weekSales / 100).toFixed(1)}L`, note: "+12% vs last week" },
  ];

  return (
    <>
      <PageTitle title="Dashboard" subtitle="Good morning, Arun. Here's how your stores are doing." />

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        {kpis.map((k) => (
          <Panel key={k.label}>
            <div className="text-sm text-slate-500">{k.label}</div>
            <div className={`mt-1 text-3xl font-semibold ${k.warn ? "text-amber-700" : ""}`}>{k.value}</div>
            <div className="mt-1 text-xs text-slate-400">{k.note}</div>
          </Panel>
        ))}
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[1.4fr_1fr]">
        <Panel title="Daily sales, all stores (₹ thousands)">
          <div className="flex h-56 items-end gap-3" role="img" aria-label="Daily sales this week">
            {dailySales.map((d) => (
              <div key={d.day} className="flex flex-1 flex-col items-center gap-2">
                <span className="text-xs text-slate-500">{d.value}</span>
                <div className="w-full rounded-t-md bg-emerald-500" style={{ height: `${(d.value / maxDay) * 170}px` }} />
                <span className="text-xs text-slate-500">{d.day}</span>
              </div>
            ))}
          </div>
        </Panel>

        <Panel title="Needs reordering">
          {low.length === 0 ? (
            <p className="text-sm text-slate-500">All products are above their reorder level.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {low.map((p) => (
                <li key={p.id} className="flex items-center justify-between py-2.5 text-sm">
                  <span>{p.name}</span>
                  <span className="flex items-center gap-2">
                    <span className="text-slate-500">
                      {p.stock} / {p.reorderAt}
                    </span>
                    <StatusPill tone="amber">Low</StatusPill>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <Link href="/stockpilot/orders" className={`${spButton.secondary} mt-4`}>
            Go to purchase orders
          </Link>
        </Panel>
      </div>
    </>
  );
}

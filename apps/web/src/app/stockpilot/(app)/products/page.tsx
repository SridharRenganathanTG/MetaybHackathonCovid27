"use client";

import { useState } from "react";
import { PageTitle, Panel, spButton, StatusPill } from "@/components/stockpilot/shell";
import { useStockPilot } from "@/components/stockpilot/store";
import { formatRupees, isLow } from "@/lib/stockpilot/data";
import { cn } from "@/lib/cn";

type Filter = "all" | "low";

export default function Products() {
  const { products, setReorderLevel } = useStockPilot();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const q = query.trim().toLowerCase();
  const shown = products.filter(
    (p) => (filter === "all" || isLow(p)) && (!q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)),
  );
  const lowCount = products.filter(isLow).length;

  function save(id: string) {
    const n = Number(draft);
    if (Number.isFinite(n) && n >= 0) setReorderLevel(id, n);
    setEditing(null);
  }

  return (
    <>
      <PageTitle title="Products" subtitle={`${products.length} products · ${lowCount} below reorder level`} />

      <Panel>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <label htmlFor="product-search" className="sr-only">
            Search products
          </label>
          <input
            id="product-search"
            type="search"
            placeholder="Search by name or SKU"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-72 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
          />
          <div role="group" aria-label="Filter" className="flex rounded-lg border border-slate-300 p-0.5">
            {(["all", "low"] as const).map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={filter === f}
                onClick={() => setFilter(f)}
                className={cn(
                  "cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium",
                  filter === f ? "bg-emerald-600 text-white" : "text-slate-600 hover:bg-slate-100",
                )}
              >
                {f === "all" ? "All products" : `Low stock (${lowCount})`}
              </button>
            ))}
          </div>
        </div>

        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 text-xs text-slate-500 uppercase">
            <tr>
              <th className="py-2 pr-4 font-medium">Product</th>
              <th className="py-2 pr-4 font-medium">SKU</th>
              <th className="py-2 pr-4 font-medium">Category</th>
              <th className="py-2 pr-4 font-medium">Price</th>
              <th className="py-2 pr-4 font-medium">In stock</th>
              <th className="py-2 pr-4 font-medium">Reorder at</th>
              <th className="py-2 font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {shown.map((p) => (
              <tr key={p.id}>
                <td className="py-3 pr-4 font-medium">{p.name}</td>
                <td className="py-3 pr-4 text-slate-500">{p.sku}</td>
                <td className="py-3 pr-4 text-slate-500">{p.category}</td>
                <td className="py-3 pr-4">{formatRupees(p.price)}</td>
                <td className={cn("py-3 pr-4", isLow(p) && "font-semibold text-amber-700")}>{p.stock}</td>
                <td className="py-3 pr-4">
                  {editing === p.id ? (
                    <span className="flex items-center gap-2">
                      <label htmlFor={`reorder-${p.id}`} className="sr-only">
                        Reorder level for {p.name}
                      </label>
                      <input
                        id={`reorder-${p.id}`}
                        autoFocus
                        type="number"
                        min={0}
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && save(p.id)}
                        className="w-20 rounded-md border border-slate-300 px-2 py-1 text-sm"
                      />
                      <button type="button" onClick={() => save(p.id)} className={spButton.secondary}>
                        Save
                      </button>
                    </span>
                  ) : (
                    <span className="flex items-center gap-2">
                      {p.reorderAt}
                      <button
                        type="button"
                        aria-label={`Edit reorder level for ${p.name}`}
                        onClick={() => {
                          setEditing(p.id);
                          setDraft(String(p.reorderAt));
                        }}
                        className="cursor-pointer rounded px-1.5 text-xs text-emerald-700 hover:bg-emerald-50"
                      >
                        Edit
                      </button>
                    </span>
                  )}
                </td>
                <td className="py-3">{isLow(p) ? <StatusPill tone="amber">Low</StatusPill> : <StatusPill tone="green">OK</StatusPill>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length === 0 && <p className="py-8 text-center text-sm text-slate-500">No products match.</p>}
      </Panel>
    </>
  );
}

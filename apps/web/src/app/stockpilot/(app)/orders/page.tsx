"use client";

import { useState } from "react";
import { PageTitle, Panel, spButton, StatusPill } from "@/components/stockpilot/shell";
import { useStockPilot } from "@/components/stockpilot/store";
import { formatRupees, isLow } from "@/lib/stockpilot/data";

export default function Orders() {
  const { products, orders, createOrderForLowStock, sendOrder, receiveOrder } = useStockPilot();
  const [notice, setNotice] = useState<string | null>(null);
  const lowCount = products.filter(isLow).length;
  const byId = new Map(products.map((p) => [p.id, p]));

  function create() {
    const order = createOrderForLowStock();
    setNotice(order ? `${order.id} created for ${order.lines.length} low-stock products.` : "No products are low on stock.");
  }

  return (
    <>
      <PageTitle
        title="Purchase orders"
        subtitle="Reorder from suppliers and track deliveries."
        action={
          <button type="button" onClick={create} disabled={lowCount === 0} className={spButton.primary}>
            Create order for low-stock items ({lowCount})
          </button>
        }
      />

      {notice && (
        <div role="status" className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      <Panel>
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 text-xs text-slate-500 uppercase">
            <tr>
              <th className="py-2 pr-4 font-medium">Order</th>
              <th className="py-2 pr-4 font-medium">Supplier</th>
              <th className="py-2 pr-4 font-medium">Items</th>
              <th className="py-2 pr-4 font-medium">Total</th>
              <th className="py-2 pr-4 font-medium">Date</th>
              <th className="py-2 pr-4 font-medium">Status</th>
              <th className="py-2 font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {orders.map((o) => {
              const total = o.lines.reduce((s, l) => s + l.qty * (byId.get(l.productId)?.price ?? 0), 0);
              return (
                <tr key={o.id}>
                  <td className="py-3 pr-4 font-medium">{o.id}</td>
                  <td className="py-3 pr-4">{o.supplier}</td>
                  <td className="py-3 pr-4 text-slate-600" title={o.lines.map((l) => byId.get(l.productId)?.name).join(", ")}>
                    {o.lines.length} {o.lines.length === 1 ? "product" : "products"}
                  </td>
                  <td className="py-3 pr-4">{formatRupees(total)}</td>
                  <td className="py-3 pr-4 text-slate-500">{o.date}</td>
                  <td className="py-3 pr-4">
                    <StatusPill tone={o.status === "Received" ? "green" : o.status === "Sent" ? "blue" : "slate"}>{o.status}</StatusPill>
                  </td>
                  <td className="py-3 text-right">
                    {o.status === "Draft" && (
                      <button type="button" onClick={() => sendOrder(o.id)} className={spButton.secondary}>
                        Send to supplier
                      </button>
                    )}
                    {o.status === "Sent" && (
                      <button
                        type="button"
                        onClick={() => {
                          receiveOrder(o.id);
                          setNotice(`${o.id} received. Stock levels are updated.`);
                        }}
                        className={spButton.secondary}
                      >
                        Mark as received
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Panel>
    </>
  );
}

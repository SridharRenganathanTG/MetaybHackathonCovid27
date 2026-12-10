"use client";

import { useState } from "react";
import { PageTitle, spButton, StatusPill } from "@/components/stockpilot/shell";
import { cn } from "@/lib/cn";

const plans = [
  {
    name: "Starter",
    price: "₹2,499",
    per: "per month",
    stores: "Up to 3 stores",
    features: ["Stock tracking", "Low-stock alerts", "Email support"],
  },
  {
    name: "Growth",
    price: "₹7,999",
    per: "per month",
    stores: "Up to 25 stores",
    features: ["Everything in Starter", "Purchase orders", "Sales reports by store", "Priority support"],
    current: true,
  },
  {
    name: "Enterprise",
    price: "Custom",
    per: "pricing",
    stores: "25+ stores",
    features: ["Everything in Growth", "ERP integrations (SAP, Tally)", "Data residency in India", "Dedicated manager"],
  },
];

export default function Plans() {
  const [asked, setAsked] = useState(false);

  return (
    <>
      <PageTitle title="Plans" subtitle="Kaveri Retail is on the Growth plan." />

      <div className="grid gap-4 lg:grid-cols-3">
        {plans.map((p) => (
          <section
            key={p.name}
            className={cn(
              "flex flex-col rounded-xl border bg-white p-6 shadow-sm",
              p.current ? "border-emerald-500 ring-1 ring-emerald-500" : "border-slate-200",
            )}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">{p.name}</h2>
              {p.current && <StatusPill tone="green">Current plan</StatusPill>}
            </div>
            <div className="mt-3">
              <span className="text-3xl font-semibold">{p.price}</span> <span className="text-sm text-slate-500">{p.per}</span>
            </div>
            <div className="mt-1 text-sm text-slate-600">{p.stores}</div>
            <ul className="mt-5 space-y-2 text-sm text-slate-600">
              {p.features.map((f) => (
                <li key={f} className="flex gap-2">
                  <span className="text-emerald-600">✓</span>
                  {f}
                </li>
              ))}
            </ul>
            {p.name === "Enterprise" && (
              <div className="mt-auto pt-6">
                {asked ? (
                  <p role="status" className="text-sm text-emerald-700">
                    Thanks. Our sales team will be in touch.
                  </p>
                ) : (
                  <button type="button" onClick={() => setAsked(true)} className={spButton.secondary}>
                    Talk to sales
                  </button>
                )}
              </div>
            )}
          </section>
        ))}
      </div>
    </>
  );
}

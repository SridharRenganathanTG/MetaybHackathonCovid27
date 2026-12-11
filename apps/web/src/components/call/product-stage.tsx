"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { CursorIcon } from "./icons";

/**
 * The shared product, edge to edge.
 * For now it draws a fake StockPilot so the UI works without Playwright.
 * With LiveKit, MetaMate's screen-share video goes here; the spotlight then uses the
 * element box that the browser worker returns with each action.
 */

export const chapters = [
  { id: "dashboard", label: "Dashboard" },
  { id: "products", label: "Products" },
  { id: "orders", label: "Orders" },
  { id: "reports", label: "Reports" },
  { id: "billing", label: "Plans" },
];

const SpotlightOn = createContext(false);

/** Wrap the thing MetaMate is explaining. While the spotlight is on, everything else dims. */
function Spot({ children, className }: { children: ReactNode; className?: string }) {
  const on = useContext(SpotlightOn);
  return (
    <div
      className={cn(
        "relative rounded-xl transition-[box-shadow] duration-700",
        on &&
          "z-10 shadow-[0_0_0_2px_var(--color-brand),0_0_40px_4px_rgb(var(--mm-c2-rgb)/0.35),0_0_0_9999px_rgb(20_20_60/0.16)]",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function ProductStage({
  page,
  actionLabel,
  ready,
  spotlight,
  frame,
  video,
}: {
  page: string;
  actionLabel: string | null;
  ready: boolean;
  spotlight: boolean;
  /** Live agent: latest picture of its browser (base64 JPEG). undefined = mock mode. */
  frame?: string | null;
  /** Live agent: its browser as LiveKit video. Preferred over frames when present. */
  video?: MediaStream | null;
}) {
  const live = frame !== undefined || video !== undefined;
  // The window takes the shape of the agent's browser (16:9 by default), learnt from the video itself.
  const [ratio, setRatio] = useState(DEFAULT_RATIO);
  return (
    <div className={cn("relative h-full w-full overflow-hidden", live ? "bg-transparent" : "bg-canvas")}>
      {live ? (
        // The agent's real browser in a rounded window: below the top controls, above the captions, so nothing covers the site.
        // It paints its own cursor and highlights what it points at.
        <div className="absolute inset-4 flex items-center justify-center [container-type:size]">
          <div
            className="overflow-hidden rounded-2xl border border-line bg-surface-2 shadow-panel"
            style={{ aspectRatio: ratio, width: `min(100cqw, ${ratio * 100}cqh)` }}
          >
            {video ? (
              <LiveVideo stream={video} onRatio={setRatio} />
            ) : (
              frame && (
                // eslint-disable-next-line @next/next/no-img-element -- a live video frame, not a static asset
                <img
                  src={`data:image/jpeg;base64,${frame}`}
                  alt="MetaMate's screen"
                  className="h-full w-full object-contain"
                  onLoad={(e) =>
                    setRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight || DEFAULT_RATIO)
                  }
                />
              )
            )}
          </div>
        </div>
      ) : (
        <SpotlightOn.Provider value={spotlight}>
          {page === "login" ? <LoginScreen /> : <AppScreen page={page} />}
        </SpotlightOn.Provider>
      )}

      {!ready && <Preparing />}

      {/* What MetaMate is doing right now */}
      {actionLabel && (
        <div className="absolute top-24 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full border border-brand/30 bg-canvas/95 px-3.5 py-1.5 text-sm text-brand-light shadow-glow backdrop-blur">
          <span className="size-3.5 animate-spin rounded-full border-2 border-brand/30 border-t-brand" />
          {actionLabel}…
        </div>
      )}
    </div>
  );
}

const DEFAULT_RATIO = 16 / 9;

/** MetaMate's screen share from LiveKit. */
function LiveVideo({ stream, onRatio }: { stream: MediaStream; onRatio: (ratio: number) => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    void el.play().catch(() => {});
    return () => {
      el.srcObject = null;
    };
  }, [stream]);
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted
      aria-label="MetaMate's screen"
      onLoadedMetadata={(e) =>
        e.currentTarget.videoHeight && onRatio(e.currentTarget.videoWidth / e.currentTarget.videoHeight)
      }
      onResize={(e) => e.currentTarget.videoHeight && onRatio(e.currentTarget.videoWidth / e.currentTarget.videoHeight)}
      className="h-full w-full object-contain"
    />
  );
}

/** MetaMate's pointer, so the prospect can see what it's showing. */
function AgentCursor() {
  return (
    <span className="pointer-events-none absolute top-1/2 -right-3 z-10 flex items-start">
      <CursorIcon className="size-5 drop-shadow" />
      <span className="mt-4 -ml-1 rounded-full bg-brand px-1.5 py-px text-[10px] font-semibold text-white shadow-glow">
        MetaMate
      </span>
    </span>
  );
}

/** Shown until MetaMate's screen is ready. */
function Preparing() {
  return (
    <div className="absolute inset-0 z-20 bg-canvas">
      <div className="flex h-full gap-6 p-8 pt-24 opacity-60">
        <div className="hidden w-44 space-y-3 sm:block">
          {[24, 32, 28, 36, 24, 30].map((w, i) => (
            <div key={i} className="h-3 animate-pulse rounded bg-surface-2" style={{ width: `${w * 4}px` }} />
          ))}
        </div>
        <div className="flex-1 space-y-4">
          <div className="h-7 w-72 animate-pulse rounded bg-surface-2" />
          <div className="grid grid-cols-3 gap-4">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-28 animate-pulse rounded-xl bg-surface-2" />
            ))}
          </div>
          <div className="h-64 animate-pulse rounded-xl bg-surface-2" />
        </div>
      </div>
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-4">
        <div className="relative">
          <span className="absolute -inset-4 animate-ping rounded-full bg-brand/15" />
          <div className="bg-brand-gradient relative size-16 rounded-full shadow-glow" />
        </div>
        <p className="text-muted">Getting your demo ready…</p>
      </div>
    </div>
  );
}

function LoginScreen() {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="w-full max-w-xs rounded-xl border border-line bg-surface p-6">
        <div className="text-lg font-semibold">StockPilot</div>
        <div className="mt-1 text-sm text-subtle">Sign in to your workspace</div>
        <div className="mt-5 space-y-3">
          <div className="rounded-md border border-line bg-surface-2 px-3 py-2 text-sm text-muted">
            demo@stockpilot.app
          </div>
          <div className="rounded-md border border-line bg-surface-2 px-3 py-2 text-sm text-muted">••••••••••</div>
          <div className="rounded-md bg-brand py-2 text-center text-sm font-medium text-white ring-2 ring-brand/40">
            Signing in…
          </div>
        </div>
      </div>
    </div>
  );
}

function AppScreen({ page }: { page: string }) {
  return (
    <div className="flex h-full">
      <aside className="hidden w-52 shrink-0 flex-col gap-1 border-r border-line bg-surface/40 p-4 pt-24 sm:flex">
        <div className="mb-3 px-2 font-semibold">StockPilot</div>
        {chapters.map((item) => (
          <div
            key={item.id}
            className={cn(
              "relative rounded-md px-2.5 py-2 text-sm transition",
              item.id === page ? "bg-brand-soft text-brand-light ring-1 ring-brand/40" : "text-subtle",
            )}
          >
            {item.label}
            {item.id === page && <AgentCursor />}
          </div>
        ))}
      </aside>
      <div className="min-w-0 flex-1 p-8 pt-24">
        {page === "dashboard" && <Dashboard />}
        {page === "products" && <Products />}
        {page === "orders" && <Orders />}
        {page === "reports" && <Reports />}
        {page === "billing" && <Billing />}
      </div>
    </div>
  );
}

function Title({ children }: { children: string }) {
  return <h3 className="mb-5 text-2xl font-semibold tracking-tight">{children}</h3>;
}

function Dashboard() {
  const kpis = [
    { label: "Stock value", value: "₹18.4L" },
    { label: "Low-stock items", value: "12" },
    { label: "Orders today", value: "37" },
  ];
  const bars = [42, 60, 48, 75, 55, 88, 66, 80, 58, 92, 70, 84];
  return (
    <div className="flex h-full flex-col">
      <Title>Dashboard</Title>
      <Spot className="grid grid-cols-3 gap-4">
        {kpis.map((k) => (
          <div key={k.label} className="rounded-xl border border-line bg-surface p-4">
            <div className="text-sm text-subtle">{k.label}</div>
            <div className="mt-1 text-3xl font-semibold">{k.value}</div>
          </div>
        ))}
      </Spot>
      <div className="mt-4 flex h-64 items-end gap-2 rounded-xl border border-line bg-surface p-5">
        {bars.map((h, i) => (
          <div
            key={i}
            className="flex-1 rounded-sm bg-gradient-to-t from-brand/40 to-brand"
            style={{ height: `${h}%` }}
          />
        ))}
      </div>
    </div>
  );
}

function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-canvas">
      <table className="w-full text-left">
        <thead className="bg-surface text-xs text-subtle">
          <tr>
            {head.map((h) => (
              <th key={h} className="px-4 py-2.5 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-line">
              {r.map((c, j) => (
                <td
                  key={j}
                  className={cn(
                    "px-4 py-3 text-sm",
                    j === 0 ? "text-fg" : "text-muted",
                    c === "Low" && "font-medium text-warning",
                  )}
                >
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Products() {
  return (
    <>
      <Title>Products</Title>
      <Spot>
        <Table
          head={["Product", "In stock", "Reorder at", "Status"]}
          rows={[
            ["Basmati Rice 5kg", "140", "50", "OK"],
            ["Sunflower Oil 1L", "22", "40", "Low"],
            ["Toor Dal 1kg", "65", "30", "OK"],
            ["Tea Powder 500g", "8", "25", "Low"],
            ["Wheat Flour 10kg", "90", "40", "OK"],
          ]}
        />
      </Spot>
    </>
  );
}

function Orders() {
  return (
    <>
      <Title>Purchase orders</Title>
      <Spot>
        <Table
          head={["Order", "Supplier", "Items", "Status"]}
          rows={[
            ["PO-1042", "Sri Balaji Traders", "6", "Draft"],
            ["PO-1041", "Kaveri Foods", "12", "Sent"],
            ["PO-1040", "Annai Wholesale", "4", "Received"],
            ["PO-1039", "Kaveri Foods", "9", "Received"],
          ]}
        />
      </Spot>
    </>
  );
}

function Reports() {
  const stores = [
    { name: "Madurai", v: 82 },
    { name: "Coimbatore", v: 68 },
    { name: "Trichy", v: 54 },
    { name: "Salem", v: 40 },
  ];
  return (
    <>
      <Title>Sales by store</Title>
      <Spot className="space-y-4 border border-line bg-surface p-5">
        {stores.map((s) => (
          <div key={s.name} className="flex items-center gap-4">
            <span className="w-28 text-sm text-muted">{s.name}</span>
            <div className="h-3.5 flex-1 rounded-full bg-surface-2">
              <div className="bg-brand-gradient h-3.5 rounded-full" style={{ width: `${s.v}%` }} />
            </div>
          </div>
        ))}
      </Spot>
    </>
  );
}

function Billing() {
  return (
    <>
      <Title>Plans</Title>
      <div className="grid grid-cols-3 gap-4">
        <div className="rounded-xl border border-line bg-surface p-5">
          <div className="text-lg font-semibold">Starter</div>
          <div className="mt-1 text-sm text-muted">Up to 3 stores</div>
        </div>
        <div className="rounded-xl border border-line bg-surface p-5">
          <div className="text-lg font-semibold">Growth</div>
          <div className="mt-1 text-sm text-muted">Up to 25 stores</div>
        </div>
        <Spot className="border border-line bg-surface p-5">
          <div className="text-lg font-semibold">Enterprise</div>
          <div className="mt-1 text-sm text-muted">Custom · Contact sales</div>
        </Spot>
      </div>
    </>
  );
}

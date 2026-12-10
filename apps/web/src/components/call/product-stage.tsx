import { cn } from "@/lib/cn";

/**
 * The shared product screen.
 * For now it draws a fake StockPilot so the UI works without Playwright.
 * Step 3 replaces the inside with MetaMate's LiveKit screen-share track; the frame and overlays stay.
 */

const nav = [
  { id: "dashboard", label: "Dashboard" },
  { id: "products", label: "Products" },
  { id: "orders", label: "Orders" },
  { id: "reports", label: "Reports" },
  { id: "billing", label: "Billing" },
];

export function ProductStage({ page, actionLabel }: { page: string; actionLabel: string | null }) {
  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-line bg-canvas">
      {/* Browser bar */}
      <div className="flex shrink-0 items-center gap-3 border-b border-line bg-surface px-3 py-2">
        <div className="flex gap-1.5">
          <span className="size-2.5 rounded-full bg-surface-3" />
          <span className="size-2.5 rounded-full bg-surface-3" />
          <span className="size-2.5 rounded-full bg-surface-3" />
        </div>
        <div className="flex-1 truncate rounded-md bg-surface-2 px-3 py-1 font-mono text-xs text-subtle">
          app.stockpilot.demo/{page === "login" ? "login" : page}
        </div>
      </div>

      <div className="min-h-0 flex-1">
        {page === "login" ? <LoginScreen /> : <AppScreen page={page} />}
      </div>

      {/* What MetaMate is doing right now */}
      {actionLabel && (
        <div className="absolute top-14 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full border border-brand/40 bg-surface/95 px-3 py-1.5 text-sm text-brand-light shadow-glow backdrop-blur">
          <span className="size-3.5 animate-spin rounded-full border-2 border-brand/30 border-t-brand" />
          {actionLabel}…
        </div>
      )}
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
          <div className="rounded-md border border-line bg-surface-2 px-3 py-2 text-sm text-muted">demo@stockpilot.app</div>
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
      <aside className="hidden w-40 shrink-0 flex-col gap-1 border-r border-line p-3 sm:flex">
        <div className="mb-3 px-2 text-sm font-semibold">StockPilot</div>
        {nav.map((item) => (
          <div
            key={item.id}
            className={cn(
              "rounded-md px-2 py-1.5 text-sm transition",
              item.id === page ? "bg-brand-soft text-brand-light ring-1 ring-brand/40" : "text-subtle",
            )}
          >
            {item.label}
          </div>
        ))}
      </aside>
      <div className="min-w-0 flex-1 overflow-hidden p-5">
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
  return <h3 className="mb-4 text-lg font-semibold">{children}</h3>;
}

function Dashboard() {
  const kpis = [
    { label: "Stock value", value: "₹18.4L" },
    { label: "Low-stock items", value: "12" },
    { label: "Orders today", value: "37" },
  ];
  const bars = [42, 60, 48, 75, 55, 88, 66, 80, 58, 92];
  return (
    <div className="flex h-full flex-col">
      <Title>Dashboard</Title>
      <div className="grid grid-cols-3 gap-3">
        {kpis.map((k) => (
          <div key={k.label} className="rounded-lg border border-line bg-surface p-3">
            <div className="text-xs text-subtle">{k.label}</div>
            <div className="mt-1 text-xl font-semibold">{k.value}</div>
          </div>
        ))}
      </div>
      <div className="mt-3 flex min-h-32 flex-1 items-end gap-2 rounded-lg border border-line bg-surface p-4">
        {bars.map((h, i) => (
          <div key={i} className="flex-1 rounded-sm bg-gradient-to-t from-brand/40 to-brand" style={{ height: `${h}%` }} />
        ))}
      </div>
    </div>
  );
}

function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <div className="overflow-hidden rounded-lg border border-line">
      <table className="w-full text-left text-sm">
        <thead className="bg-surface text-xs text-subtle">
          <tr>
            {head.map((h) => (
              <th key={h} className="px-3 py-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-line">
              {r.map((c, j) => (
                <td key={j} className={cn("px-3 py-2", j === 0 ? "text-fg" : "text-muted")}>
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
    </>
  );
}

function Orders() {
  return (
    <>
      <Title>Purchase orders</Title>
      <Table
        head={["Order", "Supplier", "Items", "Status"]}
        rows={[
          ["PO-1042", "Sri Balaji Traders", "6", "Draft"],
          ["PO-1041", "Kaveri Foods", "12", "Sent"],
          ["PO-1040", "Annai Wholesale", "4", "Received"],
          ["PO-1039", "Kaveri Foods", "9", "Received"],
        ]}
      />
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
      <div className="space-y-3 rounded-lg border border-line bg-surface p-4">
        {stores.map((s) => (
          <div key={s.name} className="flex items-center gap-3 text-sm">
            <span className="w-24 text-muted">{s.name}</span>
            <div className="h-3 flex-1 rounded-full bg-surface-2">
              <div className="h-3 rounded-full bg-brand-gradient" style={{ width: `${s.v}%` }} />
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

function Billing() {
  const plans = [
    { name: "Starter", detail: "Up to 3 stores" },
    { name: "Growth", detail: "Up to 25 stores" },
    { name: "Enterprise", detail: "Custom · Contact sales" },
  ];
  return (
    <>
      <Title>Plans</Title>
      <div className="grid grid-cols-3 gap-3">
        {plans.map((p) => (
          <div key={p.name} className="rounded-lg border border-line bg-surface p-4">
            <div className="font-semibold">{p.name}</div>
            <div className="mt-1 text-sm text-muted">{p.detail}</div>
          </div>
        ))}
      </div>
    </>
  );
}

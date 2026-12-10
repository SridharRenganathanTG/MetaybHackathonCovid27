import { Logo } from "@/components/brand/logo";
import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useRouter } from "next/router";

const steps = [
  {
    n: "01",
    title: "Start instantly",
    body: "A prospect asks for a demo and MetaMate opens a live call right away. It logs in to the real product and walks them through it.",
  },
  {
    n: "02",
    title: "Bring in a teammate",
    body: "When a question needs a human, the right person gets a brief on their phone and joins the same call with full context.",
  },
  {
    n: "03",
    title: "Learn from every call",
    body: "Each call ends with a report: what they asked, where they got stuck and when a person stepped in.",
  },
];

export default function Home() {
  const router = useRouter();

  return (
    <div className="flex flex-1 flex-col">
      <header className="sticky top-0 z-20 border-b border-line/70 bg-canvas/80 backdrop-blur">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-6">
          <Logo />
          <nav className="flex items-center gap-1">
            <a href="#how" className="hidden rounded-lg px-3 py-2 text-sm text-muted hover:text-fg sm:block">
              How it works
            </a>
            <ButtonLink href="/dashboard" variant="ghost" size="sm">
              Dashboard
            </ButtonLink>
            <ButtonLink href="/demo/new" size="sm">
              Start a demo
            </ButtonLink>
          </nav>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero */}
        <section className="relative overflow-hidden">
          <div className="bg-grid pointer-events-none absolute inset-0 [mask-image:radial-gradient(70%_60%_at_50%_0%,black,transparent)]" />
          <div className="bg-hero-glow pointer-events-none absolute inset-0" />

          <div className="relative mx-auto flex max-w-6xl flex-col items-center px-6 pt-20 pb-16 text-center sm:pt-28">
            <Badge tone="brand" dot pulse>
              AI demo agent + your team, in one call
            </Badge>

            <h1 className="mt-6 max-w-3xl text-5xl font-semibold tracking-tight text-balance sm:text-6xl">
              Your demo&apos;s best <span className="text-gradient">teammate</span>
            </h1>

            <p className="mt-5 max-w-2xl text-lg leading-8 text-pretty text-muted">
              MetaMate runs a live, personalised product demo the moment a prospect asks, and brings the right
              person from your team into the same call when a question needs a human.
            </p>

            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <ButtonLink href="/demo/new" size="lg">
                Start a demo
              </ButtonLink>
              <ButtonLink href="/dashboard" variant="secondary" size="lg">
                View past demos
              </ButtonLink>
            </div>

            <CallPreview />
          </div>
        </section>

        {/* How it works */}
        <section id="how" className="mx-auto max-w-6xl scroll-mt-20 px-6 py-20">
          <p className="text-sm font-medium text-brand-light">How it works</p>
          <h2 className="mt-2 max-w-xl text-3xl font-semibold tracking-tight">
            The agent runs the demo. Your team handles what only people can.
          </h2>

          <div className="mt-10 grid gap-4 md:grid-cols-3">
            {steps.map((s) => (
              <Card key={s.n} className="p-6 transition hover:border-line-strong">
                <span className="font-mono text-sm text-subtle">{s.n}</span>
                <h3 className="mt-3 text-lg font-semibold">{s.title}</h3>
                <p className="mt-2 text-sm leading-6 text-muted">{s.body}</p>
              </Card>
            ))}
          </div>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-6 text-sm text-subtle">
          <span>MetaMate</span>
          <span>Built for MetaThon 1.0</span>
        </div>
      </footer>
    </div>
  );
}

/** A static picture of a live call: product on screen, MetaMate tile, a teammate joining. */
function CallPreview() {
  return (
    <div className="relative mt-16 w-full max-w-4xl text-left">
      <div className="absolute -inset-x-8 -top-8 bottom-0 rounded-[28px] bg-brand/10 blur-3xl" />
      <Card className="relative overflow-hidden bg-surface/90 shadow-panel">
        {/* Window bar */}
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="size-2.5 rounded-full bg-surface-3" />
            <span className="size-2.5 rounded-full bg-surface-3" />
            <span className="size-2.5 rounded-full bg-surface-3" />
            <span className="ml-3 text-xs text-subtle">Live demo · StockPilot</span>
          </div>
          <Badge tone="danger" dot pulse>
            Live 04:12
          </Badge>
        </div>

        <div className="grid gap-3 p-3 md:grid-cols-[1fr_200px]">
          {/* Shared product screen */}
          <div className="flex min-h-64 overflow-hidden rounded-xl border border-line bg-canvas">
            <div className="hidden w-32 shrink-0 space-y-2 border-r border-line p-3 sm:block">
              <div className="h-2 w-16 rounded bg-surface-3" />
              <div className="h-6 rounded-md bg-brand-soft ring-1 ring-brand/40" />
              <div className="h-2 w-20 rounded bg-surface-2" />
              <div className="h-2 w-14 rounded bg-surface-2" />
              <div className="h-2 w-[4.5rem] rounded bg-surface-2" />
            </div>
            <div className="flex flex-1 flex-col gap-3 p-4">
              <div className="h-3 w-40 rounded bg-surface-3" />
              <div className="grid grid-cols-3 gap-2">
                {["Stock value", "Low stock", "Orders today"].map((k) => (
                  <div key={k} className="rounded-lg border border-line bg-surface p-2">
                    <div className="text-[10px] text-subtle">{k}</div>
                    <div className="mt-1 h-3 w-10 rounded bg-surface-3" />
                  </div>
                ))}
              </div>
              <div className="flex flex-1 items-end gap-1.5 rounded-lg border border-line bg-surface p-3">
                {[40, 65, 50, 80, 58, 92, 70, 85].map((h, i) => (
                  <div
                    key={i}
                    className="flex-1 rounded-sm bg-gradient-to-t from-brand/40 to-brand"
                    style={{ height: `${h}%` }}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Participants */}
          <div className="flex flex-row gap-3 md:flex-col">
            <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-brand/40 bg-brand-soft p-4">
              <div className="bg-brand-gradient size-12 rounded-full shadow-glow" />
              <span className="text-sm font-medium">MetaMate</span>
              <span className="text-xs text-brand-light">Speaking…</span>
            </div>
            <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-human/40 bg-human-soft p-4">
              <div className="flex size-12 items-center justify-center rounded-full bg-human/20 text-sm font-semibold text-human">
                PR
              </div>
              <span className="text-sm font-medium">Priya · Sales</span>
              <Badge tone="human">Joined with brief</Badge>
            </div>
          </div>
        </div>

        {/* Caption */}
        <div className="border-t border-line px-4 py-3 text-sm">
          <span className="font-medium text-brand-light">MetaMate: </span>
          <span className="text-muted">
            Priya from our sales team has joined. Priya, they&apos;re asking about pricing for 200 stores.
          </span>
        </div>
      </Card>
    </div>
  );
}

import Link from "next/link";
import Image from "next/image";
import { HeroBackdrop } from "@/components/brand/hero-backdrop";
import { Logo, LogoMark } from "@/components/brand/logo";
import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

const steps = [
  {
    n: "01",
    title: "Start instantly",
    body: "A prospect asks for a demo and MetaMate opens it right away, full screen. It logs in to the real product and walks them through it by voice.",
  },
  {
    n: "02",
    title: "Bring in an expert",
    body: "When a question needs a human, the right person gets a brief on their phone and joins the same call with full context.",
  },
  {
    n: "03",
    title: "Learn from every call",
    body: "Each call ends with a report: what they asked, where they got stuck and when a person stepped in.",
  },
];

const builtWith = ["NVIDIA Nemotron", "Deepgram", "LiveKit", "Playwright", "Next.js"];

export default function Home() {
  return (
    <div className="bg-aurora flex flex-1 flex-col">
      {/* Floats over the hero, see-through at the top; turns to frosted glass once you scroll */}
      <header className="mm-header fixed inset-x-0 top-0 z-30 border-b border-transparent">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-6">
          <Logo />
          <nav className="flex items-center gap-1">
            <a href="#how" className="hidden rounded-lg px-3 py-2 text-sm text-muted hover:text-fg sm:block">
              How it works
            </a>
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
          <HeroBackdrop />

          <div className="relative mx-auto flex max-w-6xl flex-col items-center px-6 pb-16 text-center">
            {/* First screen: exactly one viewport tall, content centred; the preview starts below the fold */}
            <div className="flex min-h-svh flex-col items-center justify-center pt-16 pb-8">
              {/* Logo lands first: small to big, from a little above; then it floats gently */}
              <div className="mm-logo animate-[mm-logo-in_1s_cubic-bezier(0.22,1,0.36,1)_both]">
                <Image
                  src="/metamate-mark-hero.png"
                  alt=""
                  width={487}
                  height={318}
                  priority
                  className="h-auto w-28 animate-[mm-float_6s_ease-in-out_1.2s_infinite] drop-shadow-[0_14px_24px_rgb(90_108_242/0.3)] sm:w-32"
                />
              </div>

              <div className="mm-rise mt-6 [animation-delay:0.5s]">
                <Badge tone="brand" dot pulse>
                  AI demo agent + your team, in one call
                </Badge>
              </div>

              <h1 className="mm-rise mt-5 max-w-4xl [animation-delay:0.65s] text-5xl font-semibold tracking-tight text-balance sm:text-6xl">
                Your demo&apos;s best <span className="text-gradient">teammate</span>
              </h1>

              <p className="mm-rise mt-4 max-w-3xl text-lg leading-7 text-pretty text-muted [animation-delay:0.8s]">
                MetaMate runs a live, personalised product demo the moment a prospect asks, and brings the right person
                from your team into the same call when a question needs a human.
              </p>

              <div className="mm-rise mt-7 flex flex-col gap-3 sm:flex-row [animation-delay:0.95s]">
                <ButtonLink href="/demo/new" size="lg">
                  Start a demo
                </ButtonLink>
                <ButtonLink href="#how" variant="secondary" size="lg">
                  See how it works
                </ButtonLink>
              </div>
            </div>

            <DemoPreview />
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
              <Card key={s.n} className="relative overflow-hidden p-6 shadow-panel transition hover:-translate-y-0.5">
                <span className="bg-brand-gradient absolute inset-x-0 top-0 h-[3px]" />
                <span className="text-gradient font-mono text-sm font-semibold">{s.n}</span>
                <h3 className="mt-3 text-lg font-semibold">{s.title}</h3>
                <p className="mt-2 text-sm leading-6 text-muted">{s.body}</p>
              </Card>
            ))}
          </div>
        </section>
      </main>

      <Footer />
    </div>
  );
}

/**
 * A miniature of the live demo screen as it really looks: the product full width with the spotlight on,
 * the top control bar with the agenda, the expert who just joined, and the floating ask bar.
 */
function DemoPreview() {
  const rows = [
    ["Basmati Rice 5kg", "140", "50", "OK"],
    ["Sunflower Oil 1L", "22", "40", "Low"],
    ["Toor Dal 1kg", "65", "30", "OK"],
    ["Tea Powder 500g", "8", "25", "Low"],
  ];
  const chat = [
    { who: "MetaMate AI", text: "Here's the Products page. Low stock is flagged store by store.", tone: "agent" },
    { who: "You", text: "What would enterprise pricing be for 200 stores?", tone: "you" },
    { who: "", text: "Bringing in Sales · Anish joined", tone: "event" },
    { who: "Anish", text: "For 200 stores we'd look at Enterprise. Let me walk you through it.", tone: "human" },
  ];

  // A miniature of the live call page. It loops: the shared screen loads (skeleton shimmer), the product appears,
  // the conversation fills in and Anish from Sales joins.
  return (
    <div className="relative mt-4 w-full max-w-5xl text-left select-none" aria-hidden="true">
      <div className="absolute -inset-x-10 -top-10 -bottom-6 rounded-[40px] bg-[radial-gradient(50%_60%_at_20%_30%,rgb(30_196_242/0.22),transparent_70%),radial-gradient(50%_60%_at_85%_40%,rgb(166_62_224/0.2),transparent_70%)] blur-2xl" />

      <div className="bg-aurora relative overflow-hidden rounded-2xl border border-line shadow-panel">
        {/* Header */}
        <div className="flex h-11 items-center gap-2.5 border-b border-line/70 bg-canvas/70 px-3.5 backdrop-blur">
          <LogoMark className="size-5" />
          <span className="text-xs font-semibold">
            Meta<span className="text-gradient">Mate</span>
          </span>
          <span className="hidden rounded-md border border-line bg-canvas px-1.5 py-0.5 text-[10px] sm:block">
            StockPilot demo · Active
          </span>
          <span className="mx-auto flex items-center gap-1.5 text-[10px] text-muted">
            <span className="size-1.5 animate-pulse rounded-full bg-danger" />
            <b className="font-medium text-fg">Live call</b> · 04:12
          </span>
          <span className="bg-brand-gradient rounded-md px-2 py-1 text-[10px] font-medium text-white">
            Invite teammate
          </span>
          <span className="rounded-md bg-danger px-2 py-1 text-[10px] font-medium text-white">End demo</span>
        </div>

        <div className="grid h-[400px] gap-3 p-3 sm:h-[440px] md:grid-cols-[minmax(0,1fr)_15rem]">
          {/* Shared screen */}
          <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-line bg-canvas/80">
            <div className="flex h-9 shrink-0 items-center justify-between border-b border-line px-3">
              <span className="text-[11px] font-semibold">MetaMate shared screen · Live product walkthrough</span>
              <span className="flex items-center gap-1 rounded-md border border-brand/25 bg-brand-soft px-1.5 py-0.5 text-[9px]">
                <span className="size-1.5 animate-pulse rounded-full bg-success" />
                <b className="text-brand-light">LIVE</b>
                <span className="text-muted">Clicking Products</span>
              </span>
            </div>

            <div className="bg-grid relative min-h-0 flex-1 p-3">
              <div className="relative h-full overflow-hidden rounded-lg border border-line bg-slate-50 shadow-panel">
                {/* Loading: skeleton with a shimmer, then it fades out */}
                <div className="absolute inset-0 z-10 flex animate-[mm-skel-out_12s_ease-in-out_infinite] bg-slate-50">
                  <div className="w-28 space-y-2 border-r border-slate-200 bg-white p-3">
                    <div className="mm-skel h-4 w-20 rounded" />
                    {[0, 1, 2, 3, 4].map((i) => (
                      <div key={i} className="mm-skel h-3 rounded" style={{ width: `${70 - i * 6}%` }} />
                    ))}
                  </div>
                  <div className="flex-1 space-y-3 p-4">
                    <div className="mm-skel h-5 w-32 rounded" />
                    <div className="mm-skel h-3 w-48 rounded" />
                    <div className="mt-4 space-y-2 rounded-lg border border-slate-200 bg-white p-3">
                      {[0, 1, 2, 3, 4].map((i) => (
                        <div key={i} className="flex gap-3">
                          <div className="mm-skel h-3 flex-[3] rounded" />
                          <div className="mm-skel h-3 flex-1 rounded" />
                          <div className="mm-skel h-3 flex-1 rounded" />
                        </div>
                      ))}
                    </div>
                  </div>
                  <span className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-canvas px-2.5 py-1 text-[10px] text-muted shadow-panel">
                    MetaMate is opening StockPilot…
                  </span>
                </div>

                {/* The product */}
                <div className="flex h-full">
                  <aside className="hidden w-28 shrink-0 border-r border-slate-200 bg-white p-3 sm:block">
                    <div className="flex items-center gap-1.5">
                      <span className="flex size-4 items-center justify-center rounded bg-emerald-600 text-[8px] font-bold text-white">
                        S
                      </span>
                      <span className="text-[11px] font-semibold text-slate-900">StockPilot</span>
                    </div>
                    <div className="mt-3 space-y-0.5">
                      {["Dashboard", "Products", "Orders", "Reports", "Plans"].map((item) => (
                        <div
                          key={item}
                          className={
                            item === "Products"
                              ? "rounded bg-emerald-50 px-1.5 py-1 text-[10px] font-medium text-emerald-700"
                              : "px-1.5 py-1 text-[10px] text-slate-600"
                          }
                        >
                          {item}
                        </div>
                      ))}
                    </div>
                  </aside>
                  <div className="relative min-w-0 flex-1 p-3">
                    <div className="text-sm font-semibold text-slate-900">Products</div>
                    <div className="text-[9px] text-slate-500">Stock across all 5 stores</div>
                    <div className="relative mt-2 overflow-hidden rounded-md border border-slate-200 bg-white shadow-[0_0_0_2px_var(--color-brand),0_0_24px_2px_rgb(90_108_242/0.3)]">
                      <table className="w-full text-left text-[10px]">
                        <thead className="bg-slate-50 text-[8px] text-slate-500 uppercase">
                          <tr>
                            {["Product", "In stock", "Reorder at", "Status"].map((h) => (
                              <th key={h} className="px-2 py-1.5 font-medium">
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((r) => (
                            <tr key={r[0]} className="border-t border-slate-100">
                              {r.map((c, j) => (
                                <td key={j} className={`px-2 py-1.5 ${j === 0 ? "text-slate-900" : "text-slate-600"}`}>
                                  {j === 3 ? (
                                    <span
                                      className={
                                        c === "Low"
                                          ? "rounded-full bg-amber-50 px-1.5 text-[8px] font-medium text-amber-700"
                                          : "rounded-full bg-emerald-50 px-1.5 text-[8px] font-medium text-emerald-700"
                                      }
                                    >
                                      {c}
                                    </span>
                                  ) : (
                                    c
                                  )}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="absolute top-[118px] left-[46%] flex items-start">
                      <svg viewBox="0 0 24 24" className="size-3.5 drop-shadow" aria-hidden="true">
                        <path
                          d="M4 3l7 17 2.5-7L21 10.5z"
                          fill="#fff"
                          stroke="#14143c"
                          strokeWidth="1.5"
                          strokeLinejoin="round"
                        />
                      </svg>
                      <span className="mt-2.5 -ml-1 rounded-full bg-brand px-1.5 text-[8px] font-semibold text-white">
                        MetaMate
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Participants and transcript */}
          <div className="hidden min-h-0 flex-col gap-2.5 overflow-hidden rounded-xl border border-line bg-canvas/85 p-3 md:flex">
            <div className="text-[11px] font-semibold">Call participants</div>
            <div className="grid grid-cols-3 gap-1.5">
              <MiniTile name="MetaMate" sub="Speaking">
                <span className="flex size-8 items-center justify-center rounded-full bg-canvas shadow-[0_0_0_2px_#1ec4f2,0_0_0_4px_rgb(166_62_224/0.35)]">
                  <LogoMark className="size-4" />
                </span>
              </MiniTile>
              <MiniTile name="You" sub="Prospect">
                <span className="flex size-8 items-center justify-center rounded-full bg-surface-3 text-[8px] font-semibold text-muted">
                  YOU
                </span>
              </MiniTile>
              <MiniTile name="Anish" sub="Sales">
                <span className="relative size-8">
                  <span className="absolute inset-0 animate-[mm-skel-out_12s_ease-in-out_infinite] rounded-full border-2 border-human/25 border-t-human" />
                  <span className="absolute inset-0 flex animate-[mm-line_12s_ease-in-out_infinite_both] items-center justify-center rounded-full bg-human text-[8px] font-semibold text-white [animation-delay:3.2s]">
                    PR
                  </span>
                </span>
              </MiniTile>
            </div>

            <div className="border-t border-line pt-2 text-[11px] font-semibold">Live transcript &amp; activity</div>
            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
              {chat.map((c, i) =>
                c.tone === "event" ? (
                  <div
                    key={i}
                    className="animate-[mm-line_12s_ease-in-out_infinite_both] rounded-md border border-brand/20 bg-brand-soft px-2 py-1 text-[9px]"
                    style={{ animationDelay: `${i * 0.8}s` }}
                  >
                    ⚡ {c.text}
                  </div>
                ) : (
                  <div
                    key={i}
                    className="animate-[mm-line_12s_ease-in-out_infinite_both]"
                    style={{ animationDelay: `${i * 0.8}s` }}
                  >
                    <div
                      className={`text-[9px] font-semibold ${c.tone === "human" ? "text-human" : c.tone === "agent" ? "text-brand-light" : "text-fg"}`}
                    >
                      {c.who}
                    </div>
                    <div className="text-[10px] leading-snug text-fg">{c.text}</div>
                  </div>
                ),
              )}
            </div>
            <div className="rounded-md border border-line-strong px-2 py-1.5 text-[9px] text-subtle">
              Ask MetaMate anything…
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function MiniTile({ name, sub, children }: { name: string; sub: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-lg border border-line bg-canvas py-2">
      {children}
      <div className="mt-1 text-[9px] font-semibold">{name}</div>
      <div className="text-[8px] text-muted">{sub}</div>
    </div>
  );
}

function Footer() {
  return (
    <footer className="relative mt-8 border-t border-line bg-canvas/70 backdrop-blur">
      <div className="bg-brand-gradient absolute inset-x-0 top-0 h-[3px]" />

      {/* Closing call to action */}
      <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-6 px-6 py-12 sm:flex-row sm:items-center">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">See MetaMate run a demo for you</h2>
          <p className="mt-1 text-muted">It takes one click and opens full screen. Ask it anything.</p>
        </div>
        <ButtonLink href="/demo/new" size="lg">
          Start a demo
        </ButtonLink>
      </div>

      <div className="mx-auto grid max-w-6xl gap-10 border-t border-line px-6 py-10 sm:grid-cols-[1.6fr_1fr_1.4fr]">
        <div>
          <Logo />
          <p className="mt-3 max-w-xs text-sm leading-6 text-muted">
            The AI demo agent that brings the right person from your team into the same call.
          </p>
        </div>

        <div>
          <div className="text-xs font-semibold tracking-wider text-subtle uppercase">Product</div>
          <ul className="mt-3 space-y-2 text-sm">
            <li>
              <a href="#how" className="text-muted hover:text-fg">
                How it works
              </a>
            </li>
            <li>
              <Link href="/demo/new" className="text-muted hover:text-fg">
                Start a demo
              </Link>
            </li>
          </ul>
        </div>

        <div>
          <div className="text-xs font-semibold tracking-wider text-subtle uppercase">Built with</div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {builtWith.map((t) => (
              <span key={t} className="rounded-full border border-line bg-surface px-2.5 py-1 text-xs text-muted">
                {t}
              </span>
            ))}
          </div>
        </div>
      </div>

      <div className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-6 py-5 text-xs text-subtle sm:flex-row sm:items-center sm:justify-between">
          <span>© 2026 MetaMate · Built in 24 hours for MetaThon 1.0</span>
          <span className="flex items-center gap-3">
            <span className="flex items-center gap-1.5">
              <span className="bg-brand-gradient size-2.5 rounded-full" /> AI
            </span>
            <span className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-full bg-human" /> Your team
            </span>
          </span>
        </div>
      </div>
    </footer>
  );
}

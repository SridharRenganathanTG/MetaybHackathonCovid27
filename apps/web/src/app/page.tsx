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

const builtWith = [
  "NVIDIA Nemotron",
  "Deepgram",
  "LiveKit",
  "Playwright",
  "Next.js",
];

export default function Home() {
  return (
    <div className="bg-aurora flex flex-1 flex-col">
      {/* Floats over the hero, see-through at the top; turns to frosted glass once you scroll */}
      <header className="mm-header fixed inset-x-0 top-0 z-30 border-b border-transparent">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-6">
          <Logo />
          <nav className="flex items-center gap-1">
            <a
              href="#how"
              className="hidden rounded-lg px-3 py-2 text-sm text-muted hover:text-fg sm:block"
            >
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
                Your demo&apos;s best{" "}
                <span className="text-gradient">teammate</span>
              </h1>

              <p className="mm-rise mt-4 max-w-3xl text-lg leading-7 text-pretty text-muted [animation-delay:0.8s]">
                MetaMate runs a live, personalised product demo the moment a
                prospect asks, and brings the right person from your team into
                the same call when a question needs a human.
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
              <Card
                key={s.n}
                className="relative overflow-hidden p-6 shadow-panel transition hover:-translate-y-0.5"
              >
                <span className="bg-brand-gradient absolute inset-x-0 top-0 h-[3px]" />
                <span className="text-gradient font-mono text-sm font-semibold">
                  {s.n}
                </span>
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

  // A miniature of the live demo page: soft gradient room, the product in a rounded window,
  // plain captions at the bottom, mic and keyboard in the corner, the expert's card on the right.
  return (
    <div className="relative mt-4 w-full max-w-5xl text-left">
      <div className="absolute -inset-x-10 -top-10 -bottom-6 rounded-[40px] bg-[radial-gradient(50%_60%_at_20%_30%,rgb(30_196_242/0.22),transparent_70%),radial-gradient(50%_60%_at_85%_40%,rgb(166_62_224/0.2),transparent_70%)] blur-2xl" />

      <div className="bg-aurora relative h-[440px] overflow-hidden rounded-2xl border border-line shadow-panel sm:h-[500px]">
        {/* Top controls */}
        <div className="absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-2 p-2.5">
          <div className="flex items-center gap-1.5 rounded-full border border-line bg-canvas/90 py-1 pr-2.5 pl-1 shadow-panel backdrop-blur">
            <LogoMark className="size-5" />
            <span className="text-[11px] font-semibold">StockPilot demo</span>
            <span className="rounded-full bg-danger/10 px-1.5 text-[10px] text-danger">
              ● 04:12
            </span>
          </div>
          <div className="hidden items-center gap-0.5 rounded-full border border-line bg-canvas/90 p-0.5 shadow-panel backdrop-blur md:flex">
            {["Dashboard", "Products", "Orders", "Reports", "Plans"].map(
              (c, i) => (
                <span
                  key={c}
                  className={
                    c === "Products"
                      ? "bg-brand-gradient rounded-full px-2 py-0.5 text-[10px] font-medium text-white"
                      : `px-2 py-0.5 text-[10px] ${i === 0 ? "text-brand-light" : "text-subtle"}`
                  }
                >
                  {i === 0 ? "✓ " : ""}
                  {c}
                </span>
              ),
            )}
          </div>
          <div className="flex items-center gap-1">
            <span className="rounded-full bg-human px-2.5 py-1 text-[10px] font-medium text-white">
              Priya is here
            </span>
            <span className="rounded-full bg-danger px-2.5 py-1 text-[10px] font-medium text-white">
              End
            </span>
          </div>
        </div>

        {/* The product, in its rounded window */}
        <div className="absolute inset-x-3 top-12 bottom-3 flex overflow-hidden rounded-xl border border-line bg-slate-50 shadow-panel">
          <aside className="hidden w-36 shrink-0 flex-col border-r border-slate-200 bg-white p-3 sm:flex">
            <div className="flex items-center gap-1.5 px-1">
              <span className="flex size-5 items-center justify-center rounded-md bg-emerald-600 text-[9px] font-bold text-white">
                S
              </span>
              <span className="text-xs font-semibold text-slate-900">
                StockPilot
              </span>
            </div>
            <div className="mt-4 space-y-0.5">
              {["Dashboard", "Products", "Orders", "Reports", "Plans"].map(
                (item) => (
                  <div
                    key={item}
                    className={
                      item === "Products"
                        ? "rounded-md bg-emerald-50 px-2 py-1.5 text-[11px] font-medium text-emerald-700"
                        : "px-2 py-1.5 text-[11px] text-slate-600"
                    }
                  >
                    {item}
                  </div>
                ),
              )}
            </div>
          </aside>

          <div className="relative min-w-0 flex-1">
            <div className="flex h-9 items-center justify-between border-b border-slate-200 bg-white px-4 text-[10px] text-slate-500">
              <span>Thursday, 11 December 2026</span>
              <span className="flex items-center gap-1.5 text-slate-600">
                Arun Kumar
                <span className="flex size-5 items-center justify-center rounded-full bg-emerald-100 text-[8px] font-semibold text-emerald-700">
                  AK
                </span>
              </span>
            </div>
            <div className="p-4">
              <div className="text-base font-semibold text-slate-900">
                Products
              </div>
              <div className="text-[10px] text-slate-500">
                Stock across all 5 stores
              </div>
              {/* Spotlight: the table is lit, everything else dims */}
              <div className="relative z-10 mt-3 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-[0_0_0_2px_var(--color-brand),0_0_32px_2px_rgb(90_108_242/0.3),0_0_0_9999px_rgb(20_20_60/0.06)]">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-slate-50 text-[9px] text-slate-500 uppercase">
                    <tr>
                      {["Product", "In stock", "Reorder at", "Status"].map(
                        (h) => (
                          <th key={h} className="px-3 py-2 font-medium">
                            {h}
                          </th>
                        ),
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r[0]} className="border-t border-slate-100">
                        {r.map((c, j) => (
                          <td
                            key={j}
                            className={`px-3 py-2 ${j === 0 ? "text-slate-900" : "text-slate-600"}`}
                          >
                            {j === 3 ? (
                              <span
                                className={
                                  c === "Low"
                                    ? "rounded-full bg-amber-50 px-1.5 py-px text-[9px] font-medium text-amber-700"
                                    : "rounded-full bg-emerald-50 px-1.5 py-px text-[9px] font-medium text-emerald-700"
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
            </div>
            {/* MetaMate's cursor */}
            <div className="absolute top-[178px] left-[42%] z-20 flex items-start">
              <svg
                viewBox="0 0 24 24"
                className="size-4 drop-shadow"
                aria-hidden="true"
              >
                <path
                  d="M4 3l7 17 2.5-7L21 10.5z"
                  fill="#fff"
                  stroke="#14143c"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                />
              </svg>
              <span className="mt-3 -ml-1 rounded-full bg-brand px-1.5 py-px text-[9px] font-semibold text-white">
                MetaMate
              </span>
            </div>
          </div>
        </div>

        {/* The expert who just joined */}
        <div className="absolute top-14 right-6 z-20 hidden w-56 rounded-xl border border-human/30 bg-canvas/95 p-3 shadow-panel backdrop-blur sm:block">
          <div className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-full bg-human-soft text-[10px] font-semibold text-human">
              PR
            </span>
            <div>
              <div className="text-[11px] font-semibold">
                Priya from Sales joined
              </div>
              <div className="text-[10px] text-muted">
                She has the full brief
              </div>
            </div>
          </div>
          <div className="mt-2 rounded-lg bg-human-soft px-2 py-1.5 text-[10px] text-fg">
            “What would enterprise pricing be for 200 stores?”
          </div>
        </div>

        {/* Captions: just the words */}
        <p
          className="absolute inset-x-0 bottom-7 z-20 mx-auto max-w-md px-4 text-center text-sm leading-relaxed font-light text-human"
          style={{
            textShadow:
              "0 0 3px #fff, 0 0 8px #fff, 0 0 16px rgb(255 255 255 / 0.9)",
          }}
        >
          For 200 stores we&apos;d look at Enterprise. Let me walk you through
          what&apos;s included.
        </p>

        {/* Mic and keyboard in the corner */}
        <div className="absolute right-6 bottom-6 z-20 flex items-center gap-1 rounded-full border border-line bg-canvas/90 p-1 shadow-panel backdrop-blur">
          <span className="flex size-7 items-center justify-center text-muted">
            <svg
              viewBox="0 0 24 24"
              className="size-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            >
              <rect x="3" y="6" width="18" height="12" rx="2" />
              <path d="M7 10h.01M11 10h.01M15 10h.01M7 14h10" />
            </svg>
          </span>
          <span className="flex size-8 items-center justify-center rounded-full bg-success text-white">
            <svg
              viewBox="0 0 24 24"
              className="size-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <rect x="9" y="3" width="6" height="11" rx="3" />
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
            </svg>
          </span>
        </div>
      </div>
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
          <h2 className="text-2xl font-semibold tracking-tight">
            See MetaMate run a demo for you
          </h2>
          <p className="mt-1 text-muted">
            It takes one click and opens full screen. Ask it anything.
          </p>
        </div>
        <ButtonLink href="/demo/new" size="lg">
          Start a demo
        </ButtonLink>
      </div>

      <div className="mx-auto grid max-w-6xl gap-10 border-t border-line px-6 py-10 sm:grid-cols-[1.6fr_1fr_1.4fr]">
        <div>
          <Logo />
          <p className="mt-3 max-w-xs text-sm leading-6 text-muted">
            The AI demo agent that brings the right person from your team into
            the same call.
          </p>
        </div>

        <div>
          <div className="text-xs font-semibold tracking-wider text-subtle uppercase">
            Product
          </div>
          <ul className="mt-3 space-y-2 text-sm">
            <li>
              <a href="#how" className="text-muted hover:text-fg">
                How it works
              </a>
            </li>
            <li>
              <a href="/demo/new" className="text-muted hover:text-fg">
                Start a demo
              </a>
            </li>
          </ul>
        </div>

        <div>
          <div className="text-xs font-semibold tracking-wider text-subtle uppercase">
            Built with
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {builtWith.map((t) => (
              <span
                key={t}
                className="rounded-full border border-line bg-surface px-2.5 py-1 text-xs text-muted"
              >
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

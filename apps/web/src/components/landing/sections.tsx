import type { ReactNode } from "react";
import { LogoMark } from "@/components/brand/logo";
import { cn } from "@/lib/cn";
import { StartDemoButton } from "./start-demo-dialog";

/*
 * The landing page's story, after the hero. One idea runs through it: colour says who is leading the demo.
 * The cool gradient is MetaMate, violet is a person from your team, and the handoff between them
 * is the moment every section points at.
 */

export function LandingSections() {
  return (
    <>
      <Journey />
      <Handoff />
      <TwoWays />
      <Compare />
      <AfterTheCall />
      <Faq />
    </>
  );
}

/* ── How a demo goes: a real sequence, so it's numbered ───────────────────────────────── */

const steps = [
  {
    lead: "ai",
    title: "A visitor asks for a demo",
    text: "They pick “MetaMate, now” or book a time with a specialist. No form to wait on.",
    visual: (
      <MiniCard>
        <div className="text-[11px] text-muted">How would you like your demo?</div>
        <div className="mt-2 rounded-lg border border-brand/40 bg-canvas px-2.5 py-1.5 text-xs font-medium shadow-[0_0_0_3px_rgb(var(--mm-c2-rgb)/0.08)]">
          MetaMate demo, now
        </div>
        <div className="mt-1.5 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs text-muted">
          With a specialist
        </div>
      </MiniCard>
    ),
  },
  {
    lead: "ai",
    title: "MetaMate shows the real product",
    text: "It opens your live app, clicks through it and explains each part in business terms, by voice or text.",
    visual: (
      <MiniCard>
        <div className="flex items-center gap-1.5 text-[11px] text-muted">
          <span className="size-1.5 animate-pulse rounded-full bg-success" /> Clicking Products
        </div>
        <div className="mt-2 space-y-1">
          {["Basmati Rice 5kg", "Sunflower Oil 1L", "Tea Powder 500g"].map((r, i) => (
            <div
              key={r}
              className={cn(
                "flex justify-between rounded-md px-2 py-1 text-[11px]",
                i === 1 ? "bg-brand-soft ring-1 ring-brand/40" : "bg-surface",
              )}
            >
              {r}
              <span className={i === 0 ? "text-success" : "text-warning"}>{i === 0 ? "OK" : "Low"}</span>
            </div>
          ))}
        </div>
      </MiniCard>
    ),
  },
  {
    lead: "human",
    title: "A question needs a person",
    text: "Pricing, contracts, a tricky integration. MetaMate briefs the right teammate and they join the same call.",
    visual: (
      <MiniCard tone="human">
        <div className="text-[11px] font-medium text-human">Sales needed now</div>
        <div className="mt-1.5 text-xs text-fg">“What would enterprise pricing be for 200 stores?”</div>
        <div className="mt-2 flex items-center gap-1.5 text-[11px] text-muted">
          <span className="flex size-5 items-center justify-center rounded-full bg-human text-[8px] font-semibold text-white">
            VI
          </span>
          Vinayaka joined with the brief
        </div>
      </MiniCard>
    ),
  },
  {
    lead: "report",
    title: "Sales gets the report",
    text: "Interest score, every question, who stepped in and the next steps, ready the moment the call ends.",
    visual: (
      <MiniCard>
        <div className="flex items-baseline justify-between">
          <span className="text-[11px] text-muted">Interest</span>
          <span className="text-sm font-semibold text-human">Hot</span>
        </div>
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-3">
          <div className="bg-brand-gradient h-full w-[78%]" />
        </div>
        <div className="mt-2 text-[11px] text-muted">3 questions, 1 handoff, 2 next steps</div>
      </MiniCard>
    ),
  },
] as const;

function Journey() {
  return (
    <section id="how" className="mx-auto max-w-6xl scroll-mt-20 px-6 py-24">
      <SectionHead
        title="How a demo goes"
        text="MetaMate leads the walkthrough. Your team takes over for the moments only a person should handle."
      />
      <ol className="relative mt-14 grid gap-10 [view-timeline-name:--mm-steps] lg:grid-cols-4 lg:gap-6">
        {/* Who leads, as a line: cool while MetaMate drives, warm when a person steps in */}
        <div
          aria-hidden="true"
          className="mm-draw absolute top-[11px] right-[calc(25%-30px)] left-3 hidden h-[3px] rounded-full bg-[linear-gradient(90deg,var(--mm-c1)_0%,var(--mm-c2)_35%,var(--mm-c3)_52%,#7c3aed_62%,#7c3aed_78%,#cdd3e7_100%)] lg:block"
        />
        {steps.map((s, i) => (
          <li key={s.title} className="relative" style={{ "--d": `${i * 4}%` } as React.CSSProperties}>
            <span
              className={cn(
                "mm-dot relative z-10 flex size-6 items-center justify-center rounded-full text-xs font-semibold text-white ring-4 ring-[#f8f9fe]",
                s.lead === "ai" ? "bg-brand" : s.lead === "human" ? "bg-human" : "bg-fg",
              )}
            >
              {i + 1}
            </span>
            <p
              className={cn(
                "mt-4 text-xs font-medium",
                s.lead === "human" ? "text-human" : s.lead === "ai" ? "text-brand-light" : "text-muted",
              )}
            >
              {s.lead === "ai" ? "MetaMate leads" : s.lead === "human" ? "Your teammate joins" : "After the call"}
            </p>
            <h3 className="mt-1 text-lg font-semibold tracking-tight">{s.title}</h3>
            <p className="mt-1.5 max-w-[34ch] text-sm leading-6 text-muted">{s.text}</p>
            <div className="mm-lit mt-5">{s.visual}</div>
          </li>
        ))}
      </ol>
    </section>
  );
}

/* ── The handoff, up close ───────────────────────────────────────────────────────────── */

const handoffPoints = [
  [
    "They know before they join",
    "MetaMate writes the brief: who the prospect is, what they've seen, the exact question.",
  ],
  ["Same call, no new link", "The teammate opens their invite link and joins the call the prospect is already in."],
  ["They can present", "Share a pricing sheet or their own screen. It replaces MetaMate's view until they stop."],
  ["MetaMate steps back", "It goes quiet while a person presents, and picks the walkthrough up again after."],
] as const;

function Handoff() {
  return (
    <section
      id="handoff"
      className="scroll-mt-20 bg-[linear-gradient(180deg,transparent,rgb(var(--mm-c2-rgb)/0.05)_30%,rgb(var(--mm-c3-rgb)/0.05)_70%,transparent)] py-24"
    >
      <div className="mx-auto grid max-w-6xl items-center gap-14 px-6 lg:grid-cols-[1fr_1.05fr]">
        <div>
          <h2 className="max-w-[18ch] text-4xl leading-[1.08] font-display font-semibold tracking-[-0.03em] text-balance sm:text-5xl">
            <Words text="When a question needs a person, they join the same call." />
          </h2>
          <p className="mm-fade mt-5 max-w-[52ch] text-lg leading-8 text-muted">
            Most demo bots end with “someone will get back to you”. MetaMate brings that someone in while the prospect
            is still interested.
          </p>
          <dl className="mt-10 grid gap-6 sm:grid-cols-2">
            {handoffPoints.map(([t, d]) => (
              <div
                key={t}
                className="mm-fade border-l-2 border-human/40 pl-4"
                style={{ "--d": `${handoffPoints.findIndex(([x]) => x === t) * 4}%` } as React.CSSProperties}
              >
                <dt className="font-semibold">{t}</dt>
                <dd className="mt-1 text-sm leading-6 text-muted">{d}</dd>
              </div>
            ))}
          </dl>
        </div>

        {/* The moment itself */}
        <div className="mm-scene relative" aria-hidden="true">
          <div className="mm-scene-in rounded-[28px] border border-line bg-canvas p-5 shadow-panel">
            <div className="grid grid-cols-3 gap-2.5">
              <Tile name="MetaMate AI" role="Listening">
                <span className="flex size-11 items-center justify-center rounded-full bg-canvas shadow-[0_0_0_2px_var(--mm-c1),0_0_0_5px_rgb(var(--mm-c3-rgb)/0.3)]">
                  <LogoMark className="size-6" />
                </span>
              </Tile>
              <Tile name="Arun" role="Prospect">
                <span className="flex size-11 items-center justify-center rounded-full bg-surface-3 text-xs font-semibold text-muted">
                  AK
                </span>
              </Tile>
              <Tile name="Vinayaka" role="Sales · Presenting" warm className="mm-join">
                <span className="flex size-11 items-center justify-center rounded-full bg-human text-xs font-semibold text-white">
                  VI
                </span>
              </Tile>
            </div>

            <div className="mm-unfold mt-4 rounded-2xl border border-human/25 bg-human-soft p-4">
              <div className="text-xs font-medium text-human">The brief Vinayaka read before joining</div>
              <p className="mt-2 font-medium">“What would enterprise pricing be for 200 stores?”</p>
              <div className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
                <span className="text-subtle">Prospect</span>
                <span>Arun Kumar, Kaveri Retail</span>
                <span className="text-subtle">Seen so far</span>
                <span>Dashboard, Products, Orders</span>
                <span className="text-subtle">MetaMate's notes</span>
                <span>Runs 5 stores today, planning 200 by next year.</span>
              </div>
            </div>

            <div className="mt-4 space-y-2.5 text-sm">
              <div className="mm-wipe flex items-center gap-2 rounded-xl border border-brand/20 bg-brand-soft px-3 py-2 text-xs">
                <span className="text-brand">⚡</span> Vinayaka is sharing their screen. MetaMate is listening quietly.
              </div>
              <div className="mm-say flex gap-2.5">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-human text-[10px] font-semibold text-white">
                  VI
                </span>
                <p className="leading-6">
                  <span className="font-semibold text-human">Vinayaka </span>
                  For 200 stores you'd be on Enterprise. Here's the pricing sheet, let me walk you through it.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ── Two ways: the same choice the "Start a demo" popup offers ───────────────────────── */

function TwoWays() {
  return (
    <section id="ways" className="mx-auto max-w-6xl scroll-mt-20 px-6 py-24">
      <SectionHead
        title="Two ways to run a demo"
        text="Visitors choose. Both run on your real product, and both can end with a person on the call."
      />
      <div className="mm-split mt-12 grid gap-6 lg:grid-cols-2">
        <div className="mm-split-l relative rounded-[28px] border border-transparent bg-[linear-gradient(#fff,#fff)_padding-box,linear-gradient(135deg,var(--mm-c1),var(--mm-c2),var(--mm-c3))_border-box] p-8 shadow-panel">
          <h3 className="font-display text-2xl font-semibold tracking-tight">MetaMate, right now</h3>
          <p className="mt-2 text-muted">For the visitor who wants to see it today, at 11 pm, from anywhere.</p>
          <ul className="mt-6 space-y-3 text-sm">
            {[
              "Starts in seconds: name, company and the product's website",
              "Walks the product in plain business language",
              "Brings in a teammate the moment a question needs one",
            ].map((t) => (
              <Check key={t} tone="ai">
                {t}
              </Check>
            ))}
          </ul>
        </div>

        <div className="mm-split-r relative rounded-[28px] border border-human/30 bg-[linear-gradient(160deg,rgb(var(--mm-c2-rgb)/0.08),rgb(var(--mm-c3-rgb)/0.05)_35%,#fff_60%),linear-gradient(#fff,#fff)] p-8 shadow-panel">
          <h3 className="font-display text-2xl font-semibold tracking-tight">With a specialist, booked</h3>
          <p className="mt-2 text-muted">For bigger deals, where a person should be there from the start.</p>
          <ul className="mt-6 space-y-3 text-sm">
            {[
              "Only shows times when someone from that team is free",
              "Assigns an owner and creates the calendar invite",
              "The owner gets the brief before the call starts",
            ].map((t) => (
              <Check key={t} tone="human">
                {t}
              </Check>
            ))}
          </ul>
          {/* A slice of the real time picker */}
          <div className="mt-7 grid grid-cols-4 gap-2" aria-hidden="true">
            {[
              ["2:00", "booked"],
              ["2:30", "free"],
              ["3:00", "picked"],
              ["3:30", "busy"],
            ].map(([t, s], i) => (
              <div
                key={t}
                style={{ "--d": `${i * 3}%` } as React.CSSProperties}
                className={cn(
                  "mm-fade rounded-lg border py-2 text-center text-xs",
                  s === "booked" && "border-human/30 bg-human-soft text-human",
                  s === "free" && "border-line bg-canvas",
                  s === "picked" && "bg-brand-gradient border-transparent text-white",
                  s === "busy" && "border-line bg-surface-2 text-subtle line-through",
                )}
              >
                {t} pm
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="mt-10 flex justify-center">
        <StartDemoButton size="lg">Start a demo</StartDemoButton>
      </div>
    </section>
  );
}

/* ── Compared with a recorded product tour ───────────────────────────────────────────── */

const rows: [string, "no" | "some" | "yes"][] = [
  ["Shows your latest product, not last quarter's", "no"],
  ["Follows what this visitor cares about", "some"],
  ["Answers questions, by voice or text", "no"],
  ["Brings a person into the demo", "no"],
  ["Tells sales what happened", "some"],
];

function Compare() {
  return (
    <section className="mx-auto max-w-4xl px-6 py-24">
      <SectionHead
        title="A recorded tour can't answer back"
        text="Tours are fine for a first look. Buyers decide on the questions."
      />
      <div className="mm-fade relative mt-10 overflow-hidden rounded-[24px] border border-line bg-canvas shadow-panel [view-timeline-name:--mm-table]">
        {/* The MetaMate column, filling from the top */}
        <div
          aria-hidden="true"
          className="mm-fill absolute inset-y-0 right-0 w-40 bg-[linear-gradient(180deg,rgb(var(--mm-c2-rgb)/0.09),rgb(var(--mm-c3-rgb)/0.07))]"
        />
        <table className="relative w-full text-left text-sm">
          <thead>
            <tr className="border-b border-line">
              <th className="px-5 py-4 font-medium text-muted">
                <span className="sr-only">Capability</span>
              </th>
              <th className="w-36 px-5 py-4 text-center font-medium text-muted">Recorded tour</th>
              <th className="w-40 px-5 py-4 text-center font-semibold whitespace-nowrap">
                <span className="inline-flex items-center gap-1.5">
                  <LogoMark className="size-4" /> MetaMate
                </span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, tour], i) => (
              <tr key={label} className="border-b border-line last:border-0">
                <td className="px-5 py-4">{label}</td>
                <td className="px-5 py-4 text-center text-muted">
                  {tour === "no" ? <Mark kind="no" /> : tour === "some" ? "Partly" : <Mark kind="yes" />}
                </td>
                <td className="px-5 py-4 text-center">
                  <span className="mm-tick inline-block" style={{ "--d": `${i * 4}%` } as React.CSSProperties}>
                    <Mark kind="yes" />
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/* ── The report ──────────────────────────────────────────────────────────────────────── */

function AfterTheCall() {
  return (
    <section className="mx-auto grid max-w-6xl items-center gap-14 px-6 py-24 lg:grid-cols-[1.05fr_1fr]">
      <div className="order-2 lg:order-1" aria-hidden="true">
        <div className="mm-print rounded-[28px] border border-line bg-canvas p-6 shadow-panel">
          <div className="flex items-baseline justify-between">
            <div>
              <div className="font-semibold">StockPilot live demo</div>
              <div className="text-xs text-muted">Arun Kumar, Kaveri Retail</div>
            </div>
            <div className="text-right">
              <div className="text-2xl font-semibold text-human">Hot</div>
              <div className="text-xs text-muted">
                <span className="mm-score" /> of 100
              </div>
            </div>
          </div>
          <div className="mt-5 space-y-2">
            {[
              ["Show me the products with low stock", "Answered by MetaMate", "ai"],
              ["Can I create orders for them?", "Answered by MetaMate", "ai"],
              ["What is enterprise pricing for 200 stores?", "Escalated to a person", "human"],
            ].map(([q, tag, t], i) => (
              <div
                key={q}
                className="flex items-center justify-between gap-3 rounded-xl bg-surface px-3 py-2.5 text-sm"
              >
                <span>{q}</span>
                <span
                  className={cn(
                    "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium",
                    t === "ai" ? "bg-brand-soft text-brand-light" : "bg-human-soft text-human",
                  )}
                >
                  {tag}
                </span>
              </div>
            ))}
          </div>
          <div className="mt-5 border-t border-line pt-4 text-sm">
            <div className="font-medium">Next steps</div>
            <ul className="mt-2 space-y-1.5 text-muted">
              <li>Vinayaka to send the enterprise quote within 24 hours</li>
              <li>Offer a pilot in 2–3 of their stores</li>
            </ul>
          </div>
        </div>
      </div>
      <div className="order-1 lg:order-2">
        <h2 className="max-w-[16ch] text-4xl leading-[1.08] font-display font-semibold tracking-[-0.03em] text-balance sm:text-5xl">
          <Words text="Sales gets the story, not a recording." />
        </h2>
        <p className="mm-fade mt-5 max-w-[50ch] text-lg leading-8 text-muted">
          Every demo ends with a report: how interested they are, what they asked, which answers needed a person, and
          what to do next. Copy it into your CRM or save it as a PDF.
        </p>
      </div>
    </section>
  );
}

/* ── Questions ───────────────────────────────────────────────────────────────────────── */

const faqs = [
  [
    "Does it use our real product?",
    "Yes. MetaMate opens your live app in its own browser, using a demo account you give it, and the visitor watches it work. It never clicks pay, delete or log out.",
  ],
  [
    "What if MetaMate doesn't know the answer?",
    "It says so and brings in the right person from your team, with a brief, without ending the call.",
  ],
  [
    "What does the teammate need?",
    "A browser. They open the invite link, read the brief, and join the same call with camera, mic and screen sharing.",
  ],
  [
    "Can visitors talk instead of typing?",
    "Yes. They can speak, type, or interrupt MetaMate mid-sentence, the way they would with a person.",
  ],
  ["Is the call recorded?", "No video is recorded. The conversation becomes a written report for your sales team."],
  [
    "What is it built on?",
    "NVIDIA Nemotron for reasoning, Deepgram for speech, LiveKit for the call and Playwright to drive the product's browser.",
  ],
] as const;

function Faq() {
  return (
    <section id="faq" className="mx-auto max-w-3xl scroll-mt-20 px-6 py-24">
      <SectionHead title="Questions" />
      <div className="mm-fade mt-8 divide-y divide-line rounded-[24px] border border-line bg-canvas shadow-panel">
        {faqs.map(([q, a], i) => (
          <details key={q} className="group px-6 py-1 [&_summary::-webkit-details-marker]:hidden">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 font-medium focus-visible:outline-2 focus-visible:outline-brand">
              {q}
              <span className="text-xl leading-none text-subtle transition group-open:rotate-45">+</span>
            </summary>
            <p className="max-w-[62ch] pb-5 leading-7 text-muted">{a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

/* ── Small pieces ────────────────────────────────────────────────────────────────────── */

/** A heading whose words slide up from behind their line, one after another, as it scrolls into view. */
function Words({ text }: { text: string }) {
  return (
    <>
      {text.split(" ").map((w, i, all) => (
        <span key={i}>
          <span className="mm-mask">
            <span style={{ "--i": i } as React.CSSProperties}>{w}</span>
          </span>
          {i < all.length - 1 ? " " : ""}
        </span>
      ))}
    </>
  );
}

function SectionHead({ title, text }: { title: string; text?: string }) {
  return (
    <div className="max-w-2xl">
      <h2 className="text-4xl leading-[1.08] font-display font-semibold tracking-[-0.03em] text-balance sm:text-5xl">
        <Words text={title} />
      </h2>
      {text && (
        <p className="mm-fade mt-4 text-lg leading-8 text-muted" style={{ "--d": "6%" } as React.CSSProperties}>
          {text}
        </p>
      )}
    </div>
  );
}

function MiniCard({ children, tone }: { children: ReactNode; tone?: "human" }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "rounded-2xl border bg-canvas p-3.5 shadow-panel",
        tone === "human"
          ? "border-human/30 bg-[linear-gradient(160deg,rgb(var(--mm-c2-rgb)/0.07),rgb(var(--mm-c3-rgb)/0.04)_40%,#fff)]"
          : "border-line",
      )}
    >
      {children}
    </div>
  );
}

function Tile({
  name,
  role,
  warm,
  className,
  children,
}: {
  name: string;
  role: string;
  warm?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        className,
        "flex flex-col items-center rounded-2xl border px-2 py-3.5 text-center",
        warm ? "border-human ring-2 ring-human/25" : "border-line",
      )}
    >
      {children}
      <div className="mt-2 text-sm font-semibold">{name}</div>
      <div className={cn("text-[11px]", warm ? "text-human" : "text-muted")}>{role}</div>
    </div>
  );
}

function Check({ children, tone }: { children: ReactNode; tone: "ai" | "human" }) {
  return (
    <li className="flex gap-3">
      <span
        className={cn(
          "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] text-white",
          tone === "ai" ? "bg-brand" : "bg-human",
        )}
      >
        ✓
      </span>
      <span className="leading-6">{children}</span>
    </li>
  );
}

function Mark({ kind }: { kind: "yes" | "no" }) {
  return kind === "yes" ? (
    <span
      className="inline-flex size-6 items-center justify-center rounded-full bg-success/12 text-success"
      aria-label="Yes"
    >
      ✓
    </span>
  ) : (
    <span
      className="inline-flex size-6 items-center justify-center rounded-full bg-surface-3 text-subtle"
      aria-label="No"
    >
      ✕
    </span>
  );
}

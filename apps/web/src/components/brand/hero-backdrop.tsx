// Landing hero background: slow silk waves in the logo colours plus twinkling dots. Pure CSS/SVG, no JS.

// A sine-like wave that repeats every 1440px, drawn twice as wide so sliding it by half loops seamlessly.
const wave = (y: number, a: number) =>
  `M0 ${y} Q360 ${y - 2 * a} 720 ${y} T1440 ${y} T2160 ${y} T2880 ${y} L2880 900 L0 900Z`;
const line = (y: number, a: number) =>
  `M0 ${y} Q360 ${y - 2 * a} 720 ${y} T1440 ${y} T2160 ${y} T2880 ${y}`;

const layers = [
  { d: wave(470, 70), from: "#1ec4f2", to: "#a63ee0", opacity: 0.15, secs: 26 },
  {
    d: wave(540, -60),
    from: "#a63ee0",
    to: "#5a6cf2",
    opacity: 0.18,
    secs: 34,
  },
  { d: wave(620, 45), from: "#5a6cf2", to: "#1ec4f2", opacity: 0.1, secs: 22 },
];

// Fixed positions so server and browser render the same dots.
const dots = Array.from({ length: 28 }, (_, i) => ({
  left: (i * 37 + 11) % 100,
  top: 18 + ((i * 53) % 62),
  size: 3 + (i % 3) * 2,
  delay: (i * 0.7) % 5,
  color: i % 3 === 0 ? "#1ec4f2" : i % 3 === 1 ? "#a63ee0" : "#5a6cf2",
}));

export function HeroBackdrop() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 top-0 h-[820px] overflow-hidden [mask-image:linear-gradient(black_75%,transparent)] motion-reduce:hidden"
    >
      <svg
        className="absolute inset-x-0 top-0 h-full w-[200%] min-w-[2880px]"
        viewBox="0 0 2880 900"
        preserveAspectRatio="none"
      >
        <defs>
          {layers.map((l, i) => (
            <linearGradient
              key={i}
              id={`mm-silk-${i}`}
              x1="0"
              x2="1"
              y1="0"
              y2="0.4"
            >
              <stop offset="0" stopColor={l.from} />
              <stop offset="0.5" stopColor={l.to} />
              <stop offset="1" stopColor={l.from} />
            </linearGradient>
          ))}
        </defs>
        {layers.map((l, i) => (
          <g
            key={i}
            style={{
              animation: `mm-drift ${l.secs}s linear infinite ${i % 2 ? "reverse" : ""}`,
            }}
          >
            <path d={l.d} fill={`url(#mm-silk-${i})`} opacity={l.opacity} />
            <path
              d={line(i === 1 ? 540 : 470, i === 1 ? -60 : 70)}
              fill="none"
              stroke="#fff"
              strokeOpacity="0.55"
              strokeWidth="1.5"
            />
          </g>
        ))}
      </svg>
      {dots.map((d, i) => (
        <span
          key={i}
          className="absolute rounded-full"
          style={{
            left: `${d.left}%`,
            top: `${d.top}%`,
            width: d.size,
            height: d.size,
            background: d.color,
            boxShadow: `0 0 ${d.size * 2}px ${d.color}`,
            animation: `mm-twinkle 4s ease-in-out ${d.delay}s infinite`,
          }}
        />
      ))}
    </div>
  );
}

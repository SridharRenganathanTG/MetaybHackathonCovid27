import type { Metadata } from "next";
import { Bricolage_Grotesque, Geist_Mono, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

// Body and interface text: friendly, very readable at small sizes.
const jakarta = Plus_Jakarta_Sans({
  variable: "--font-jakarta",
  subsets: ["latin"],
});

// Headlines: a grotesque with character, used for page titles and section headings.
const bricolage = Bricolage_Grotesque({
  variable: "--font-bricolage",
  subsets: ["latin"],
  axes: ["opsz", "wdth"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "MetaMate — Your demo's best teammate",
  description:
    "An AI demo agent that runs live product demos and brings the right person from your team into the same call.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${jakarta.variable} ${bricolage.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col bg-canvas text-fg">
        {/* Recolours the logo image (cyan → purple) to the brand's wine → orange; used from globals.css */}
        <svg aria-hidden="true" className="absolute size-0">
          <filter id="mm-ember-map" colorInterpolationFilters="sRGB">
            <feColorMatrix type="matrix" values="0.3 0.6 0.1 0 0  0.3 0.6 0.1 0 0  0.3 0.6 0.1 0 0  0 0 0 1 0" />
            <feComponentTransfer>
              <feFuncR type="table" tableValues="0.36 0.62 0.96 1" />
              <feFuncG type="table" tableValues="0.04 0.1 0.42 0.62" />
              <feFuncB type="table" tableValues="0.16 0.2 0.12 0.3" />
            </feComponentTransfer>
          </filter>
        </svg>
        {children}
      </body>
    </html>
  );
}

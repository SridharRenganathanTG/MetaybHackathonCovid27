import type { Metadata } from "next";
import type { ReactNode } from "react";
import { StockPilotShell } from "@/components/stockpilot/shell";
import { StockPilotProvider } from "@/components/stockpilot/store";

export const metadata: Metadata = {
  title: "StockPilot",
  description: "Inventory and ordering for multi-store retail (sample product for MetaMate demos).",
};

export default function StockPilotLayout({ children }: { children: ReactNode }) {
  return (
    <StockPilotProvider>
      <StockPilotShell>{children}</StockPilotShell>
    </StockPilotProvider>
  );
}

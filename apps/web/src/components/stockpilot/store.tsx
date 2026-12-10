"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { initialOrders, initialProducts, isLow, suppliers, type Order, type Product } from "@/lib/stockpilot/data";

/** StockPilot's demo data, shared across its pages. Resets on reload, which is what a demo wants. */
type Store = {
  products: Product[];
  orders: Order[];
  setReorderLevel: (productId: string, level: number) => void;
  createOrderForLowStock: () => Order | null;
  sendOrder: (orderId: string) => void;
  receiveOrder: (orderId: string) => void;
};

const StoreContext = createContext<Store | null>(null);

export function StockPilotProvider({ children }: { children: ReactNode }) {
  const [products, setProducts] = useState(initialProducts);
  const [orders, setOrders] = useState(initialOrders);

  const setReorderLevel = useCallback((productId: string, level: number) => {
    setProducts((ps) => ps.map((p) => (p.id === productId ? { ...p, reorderAt: Math.max(0, Math.round(level)) } : p)));
  }, []);

  const createOrderForLowStock = useCallback(() => {
    const low = products.filter(isLow);
    if (low.length === 0) return null;
    const nextNumber = Math.max(...orders.map((o) => Number(o.id.slice(3)))) + 1;
    const order: Order = {
      id: `PO-${nextNumber}`,
      supplier: suppliers[0],
      // Order enough to reach twice the reorder level
      lines: low.map((p) => ({ productId: p.id, qty: p.reorderAt * 2 - p.stock })),
      status: "Draft",
      date: "2026-12-11",
    };
    setOrders((os) => [order, ...os]);
    return order;
  }, [products, orders]);

  const sendOrder = useCallback((orderId: string) => {
    setOrders((os) => os.map((o) => (o.id === orderId && o.status === "Draft" ? { ...o, status: "Sent" } : o)));
  }, []);

  const receiveOrder = useCallback(
    (orderId: string) => {
      const order = orders.find((o) => o.id === orderId);
      if (!order || order.status !== "Sent") return;
      setOrders((os) => os.map((o) => (o.id === orderId ? { ...o, status: "Received" } : o)));
      // Received stock goes onto the shelves
      setProducts((ps) =>
        ps.map((p) => {
          const line = order.lines.find((l) => l.productId === p.id);
          return line ? { ...p, stock: p.stock + line.qty } : p;
        }),
      );
    },
    [orders],
  );

  const value = useMemo(
    () => ({ products, orders, setReorderLevel, createOrderForLowStock, sendOrder, receiveOrder }),
    [products, orders, setReorderLevel, createOrderForLowStock, sendOrder, receiveOrder],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStockPilot() {
  const store = useContext(StoreContext);
  if (!store) throw new Error("useStockPilot must be used inside StockPilotProvider");
  return store;
}

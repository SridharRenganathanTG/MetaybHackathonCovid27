/** StockPilot sample data. Entirely made up, for demos only. */

export type Product = {
  id: string;
  name: string;
  sku: string;
  category: "Grains" | "Oils" | "Pulses" | "Beverages" | "Spices" | "Snacks";
  stock: number;
  reorderAt: number;
  price: number; // ₹ per unit
};

export type OrderStatus = "Draft" | "Sent" | "Received";

export type Order = {
  id: string;
  supplier: string;
  lines: { productId: string; qty: number }[];
  status: OrderStatus;
  date: string; // ISO date
};

export const initialProducts: Product[] = [
  { id: "p1", name: "Basmati Rice 5kg", sku: "GR-1001", category: "Grains", stock: 140, reorderAt: 50, price: 620 },
  { id: "p2", name: "Sunflower Oil 1L", sku: "OL-2001", category: "Oils", stock: 22, reorderAt: 40, price: 165 },
  { id: "p3", name: "Toor Dal 1kg", sku: "PL-3001", category: "Pulses", stock: 65, reorderAt: 30, price: 148 },
  { id: "p4", name: "Tea Powder 500g", sku: "BV-4001", category: "Beverages", stock: 8, reorderAt: 25, price: 260 },
  { id: "p5", name: "Wheat Flour 10kg", sku: "GR-1002", category: "Grains", stock: 90, reorderAt: 40, price: 455 },
  { id: "p6", name: "Groundnut Oil 1L", sku: "OL-2002", category: "Oils", stock: 54, reorderAt: 30, price: 210 },
  { id: "p7", name: "Moong Dal 1kg", sku: "PL-3002", category: "Pulses", stock: 12, reorderAt: 25, price: 132 },
  { id: "p8", name: "Filter Coffee 250g", sku: "BV-4002", category: "Beverages", stock: 47, reorderAt: 20, price: 185 },
  { id: "p9", name: "Turmeric Powder 200g", sku: "SP-5001", category: "Spices", stock: 75, reorderAt: 30, price: 64 },
  { id: "p10", name: "Red Chilli Powder 200g", sku: "SP-5002", category: "Spices", stock: 18, reorderAt: 30, price: 78 },
  { id: "p11", name: "Murukku 200g", sku: "SN-6001", category: "Snacks", stock: 96, reorderAt: 40, price: 55 },
  { id: "p12", name: "Ponni Rice 25kg", sku: "GR-1003", category: "Grains", stock: 33, reorderAt: 20, price: 1450 },
];

export const initialOrders: Order[] = [
  { id: "PO-1041", supplier: "Kaveri Foods", lines: [{ productId: "p3", qty: 60 }, { productId: "p9", qty: 40 }], status: "Sent", date: "2026-12-09" },
  { id: "PO-1040", supplier: "Annai Wholesale", lines: [{ productId: "p11", qty: 80 }], status: "Received", date: "2026-12-07" },
  { id: "PO-1039", supplier: "Kaveri Foods", lines: [{ productId: "p1", qty: 100 }, { productId: "p5", qty: 50 }], status: "Received", date: "2026-12-04" },
];

export const suppliers = ["Sri Balaji Traders", "Kaveri Foods", "Annai Wholesale"];

/** Sales by store, ₹ thousands. */
export const salesByStore = {
  week: [
    { store: "Madurai", value: 412 },
    { store: "Chennai T. Nagar", value: 388 },
    { store: "Coimbatore", value: 341 },
    { store: "Trichy", value: 266 },
    { store: "Salem", value: 198 },
  ],
  month: [
    { store: "Chennai T. Nagar", value: 1684 },
    { store: "Madurai", value: 1592 },
    { store: "Coimbatore", value: 1410 },
    { store: "Trichy", value: 1102 },
    { store: "Salem", value: 846 },
  ],
};

/** Daily sales across all stores this week, ₹ thousands. */
export const dailySales = [
  { day: "Mon", value: 214 },
  { day: "Tue", value: 236 },
  { day: "Wed", value: 198 },
  { day: "Thu", value: 251 },
  { day: "Fri", value: 289 },
  { day: "Sat", value: 342 },
  { day: "Sun", value: 275 },
];

export const isLow = (p: Product) => p.stock < p.reorderAt;

export const formatRupees = (n: number) =>
  n >= 100000 ? `₹${(n / 100000).toFixed(1)}L` : `₹${n.toLocaleString("en-IN")}`;

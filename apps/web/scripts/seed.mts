// Sample data for the admin dashboards: npm run db:seed --workspace=apps/web  (add -- --clear to only remove it).
// Every row it writes has an id starting with "seed-", and reruns replace them, so real data is never touched.
import { existsSync } from "node:fs";

for (const f of ["../.env", ".env"]) if (existsSync(f)) process.loadEnvFile(f);
const [{ db: getDb }, { demos, bookings, demoMessages, demoFeedback }, { like }, { goodTags, badTags }] = await Promise.all([import("../src/lib/server/db/index"), import("../src/lib/server/db/schema"), import("drizzle-orm"), import("../src/lib/demo/report")]);
const db = getDb();

await db.delete(demoFeedback).where(like(demoFeedback.demoId, "seed-%"));
await db.delete(demoMessages).where(like(demoMessages.demoId, "seed-%"));
await db.delete(bookings).where(like(bookings.id, "seed-%"));
await db.delete(demos).where(like(demos.id, "seed-%"));
if (process.argv.includes("--clear")) {
  console.log("Removed sample data.");
  process.exit(0);
}

// Deterministic, so every seed looks the same.
let s = 27;
const rand = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = <T,>(a: readonly T[]) => a[Math.floor(rand() * a.length)];

const clients = [
  ["Ananya Rao", "Lumen Retail", "lumenretail"],
  ["Marcus Lee", "Northwind Foods", "northwind"],
  ["Priya Natarajan", "Kaveri Pharma", "kaveripharma"],
  ["Daniel Okafor", "Atlas Hardware", "atlashw"],
  ["Sofia Martins", "Bloom & Co", "bloomco"],
  ["Rahul Mehta", "UrbanCart", "urbancart"],
  ["Emily Chen", "Pacific Apparel", "pacificapparel"],
  ["Arjun Iyer", "FreshBasket", "freshbasket"],
  ["Hannah Schmidt", "Alpen Outdoor", "alpenoutdoor"],
  ["Karthik Subramanian", "Velocity Auto Parts", "velocityparts"],
  ["Olivia Brown", "Maple Home Goods", "maplehome"],
  ["Vikram Singh", "Spice Route Exports", "spiceroute"],
  ["Grace Kim", "Seoul Beauty Lab", "seoulbeauty"],
  ["Mohammed Al-Farsi", "Desert Logistics", "desertlogistics"],
  ["Lakshmi Pillai", "Coastal Electronics", "coastalelec"],
  ["Tom Becker", "Brightside Pet Supply", "brightsidepet"],
  ["Neha Kapoor", "Artisan Textiles", "artisantex"],
  ["James Wilson", "Summit Office Supply", "summitoffice"],
] as const;

// Q&A beats a demo is built from. [prospect question, MetaMate answer, topic].
const beats = [
  ["How does StockPilot track stock across multiple warehouses?", "Each warehouse is its own location. The dashboard rolls them up, and you can filter any report by location.", "Multi-warehouse"],
  ["Can it warn us before we run out of a product?", "Yes. Every product has a reorder point; when stock drops below it you get an alert and a suggested purchase order.", "Low-stock alerts"],
  ["What does pricing look like for a team of 20?", "Plans are per seat. For 20 people the Growth plan fits, and annual billing takes about 15% off.", "Pricing"],
  ["Does it integrate with Shopify and our accounting tool?", "Shopify syncs orders and stock both ways. For accounting there are connectors for QuickBooks, Xero and Tally.", "Integrations"],
  ["How long does onboarding usually take?", "Most teams import their catalogue in a day and are live within two weeks, with a guided setup call.", "Onboarding"],
  ["Is our data secure? We have audit requirements.", "Data is encrypted at rest and in transit, every change is logged, and you can export the audit trail any time.", "Security"],
  ["Can I see the reports for sales by category?", "Here on Reports: revenue by category for the last 30 days, and you can export it to CSV.", "Reports"],
  ["How do purchase orders work?", "From Orders you can raise a PO, send it to the supplier, and receive stock against it when it arrives.", "Orders"],
  ["Can we handle barcode scanning on the warehouse floor?", "Yes, the mobile app scans barcodes for receiving, picking and stock counts.", "Barcode scanning"],
  ["What happens to billing if we add more users mid-year?", "New seats are prorated for the rest of the term, shown on the Billing page before you confirm.", "Billing"],
] as const;
const objections = [
  "That's a bit above our current budget.",
  "We tried a similar tool before and adoption was slow.",
  "Our IT team will need to review the security documents.",
  "We're locked into our current vendor until next quarter.",
];
const handoffs = [
  ["sales", "Vinayaka", "Sales", "Wants a custom quote for a multi-year contract"],
  ["sales", "Azad", "Sales", "Asked about volume discounts for 50+ seats"],
  ["product", "Sridhar", "Product", "Needs a feature that isn't on the roadmap page"],
  ["operations", "Alagar", "Operations", "Wants a migration plan from their spreadsheets"],
  ["business_analyst", "Sridhar", "Business analysis", "Wants an ROI estimate for their warehouse team"],
] as const;

const now = Date.now();
const DAY = 86_400_000;
const demoRows: (typeof demos.$inferInsert)[] = [];
const messageRows: (typeof demoMessages.$inferInsert)[] = [];
const bookingRows: (typeof bookings.$inferInsert)[] = [];
const feedbackRows: (typeof demoFeedback.$inferInsert)[] = [];
const RATINGS = [5, 4, 5, 3, 4, 5, 5, 2, 4, 5, 4, 3, 5, 4, 1, 5, 4, 5, 3, 4, 5, 4, 5, 2];
const comments: Record<number, string[]> = {
  5: ["Honestly better than most live demos I've had.", "Loved that it answered pricing questions straight away.", "Very clear. Sharing this with our ops lead.", "Fast, friendly and it actually clicked through the real product."],
  4: ["Good walkthrough, would like a deeper look at reports.", "Helpful. The handoff to sales was smooth.", "Nice, a couple of pauses but it got there."],
  3: ["Decent overview, but I had to repeat one question.", "OK. Wanted more on integrations."],
  2: ["It missed my question about Tally sync.", "A bit slow to respond at times."],
  1: ["Audio kept cutting out, couldn't follow."],
};

// 36 demos over the last 30 days, a bit busier recently.
for (let i = 0; i < 36; i++) {
  const [name, company, domain] = pick(clients);
  const id = `seed-demo-${i + 1}`;
  const start = now - Math.floor(Math.pow(rand(), 1.6) * 30 * DAY) - Math.floor(rand() * 8) * 3_600_000;
  demoRows.push({ id, name, email: `${name.split(" ")[0].toLowerCase()}@${domain}.example.com`, company, productUrl: "https://metamate.example.com/stockpilot/dashboard", productName: "StockPilot", createdAt: new Date(start), updatedAt: new Date(start) });

  let t = start;
  const say = (speaker: "prospect" | "agent" | "human" | "system", text: string, extra: Partial<typeof demoMessages.$inferInsert> = {}) => {
    t += 15_000 + Math.floor(rand() * 75_000);
    messageRows.push({ demoId: id, speaker, name: speaker === "prospect" ? name : speaker === "agent" ? "MetaMate" : extra.name ?? "", text, at: new Date(t), ...extra });
  };
  say("agent", `Hi ${name.split(" ")[0]}, I'm MetaMate. I'll walk you through StockPilot. What matters most to ${company}?`);
  const shown = [...beats].sort(() => rand() - 0.5).slice(0, 2 + Math.floor(rand() * 4));
  for (const [q, a] of shown) {
    say("prospect", q);
    say("agent", a);
  }
  if (rand() < 0.35) {
    say("prospect", pick(objections));
    say("agent", "That's fair. I can share the details and bring in someone from our team to work through it with you.");
  }
  if (rand() < 0.3) {
    const [department, person, role, reason] = pick(handoffs);
    say("system", `Bringing in ${department}: ${reason}`, { kind: "handoff", meta: { department, reason } });
    say("system", `${person} (${role}) joined`, { kind: "human_joined", name: person, meta: { role } });
    say("human", `Hi ${name.split(" ")[0]}, ${person} here. Happy to help with that. Let me take you through the options.`, { name: person });
    say("prospect", "Great, that answers it. Can you send this over by email?");
  } else if (rand() < 0.5) say("prospect", "This looks good. What are the next steps?");
  if (rand() < 0.92) say("system", "Call ended", { kind: "session_ended" });

  // ~75% leave a rating, mostly happy: 5/4 common, a few 3s, the odd 1-2.
  if (rand() < 0.75) {
    const rating = RATINGS[feedbackRows.length % RATINGS.length]!; // fixed mix: rand() right after the 0.75 check is correlated with it
    const pool = rating >= 4 ? goodTags : rating <= 2 ? badTags : [...goodTags, ...badTags];
    const tags = [...new Set([pick(pool), pick(pool)])].slice(0, 1 + Math.floor(rand() * 2));
    feedbackRows.push({ demoId: id, rating, tags, comment: rand() < 0.6 ? pick(comments[rating]) : "", at: new Date(t + 60_000) });
  }
}

// 14 bookings: some done, most upcoming, at 30-minute slots in IST working hours.
const owners = [["sales", "Vinayaka"], ["sales", "Azad"], ["product", "Sridhar"], ["operations", "Alagar"], ["business_analyst", "Sridhar"]] as const;
const goals = ["Rollout plan for 3 warehouses", "Pricing for 40 seats", "Shopify + Tally integration walkthrough", "Security review with our IT lead", "Replace our spreadsheets", "ROI for the finance team", ""];
for (let i = 0; i < 14; i++) {
  const [name, company, domain] = pick(clients);
  const dayOffset = Math.floor(rand() * 16) - 5; // 5 days ago .. 10 days ahead
  const istMidnight = Math.floor((now + 330 * 60_000) / DAY) * DAY - 330 * 60_000;
  const start = istMidnight + dayOffset * DAY + (10 * 60 + 30 * Math.floor(rand() * 16)) * 60_000;
  const assisted = rand() < 0.75;
  const [department, ownerName] = pick(owners);
  bookingRows.push({
    id: `seed-bk-${i + 1}`,
    sessionId: `seed-bk-${i + 1}`,
    name,
    email: `${name.split(" ")[0].toLowerCase()}@${domain}.example.com`,
    company,
    productUrl: "https://metamate.example.com/stockpilot/dashboard",
    productName: "StockPilot",
    goal: pick(goals),
    mode: assisted ? "assisted" : "solo",
    department: assisted ? department : null,
    ownerName: assisted ? ownerName : null,
    start: new Date(start),
    end: new Date(start + 30 * 60_000),
    createdAt: new Date(Math.min(now, start) - Math.floor(rand() * 4 + 1) * DAY),
  });
}

await db.insert(demos).values(demoRows);
await db.insert(demoMessages).values(messageRows);
await db.insert(bookings).values(bookingRows);
await db.insert(demoFeedback).values(feedbackRows);
console.log(`Seeded ${demoRows.length} demos, ${messageRows.length} messages, ${bookingRows.length} bookings, ${feedbackRows.length} ratings.`);
process.exit(0);

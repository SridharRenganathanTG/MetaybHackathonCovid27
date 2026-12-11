import { toBrief, type HandoffBrief } from "./brief";
import { departmentLabel, type Department } from "./types";

/**
 * "Schedule for later": slots, team calendars and owner assignment.
 * Calendars are simulated for the hackathon (no real company calendars allowed): each teammate gets a fixed,
 * repeatable set of busy slots. Swap `isBusy` for Google Calendar free/busy or Cal.com to make it real.
 */

export type Teammate = { id: string; name: string; department: Department };

export const roster: Teammate[] = [
  { id: "vinayaka", name: "Vinayaka", department: "sales" },
  { id: "azad", name: "Azad", department: "sales" },
  { id: "sridhar", name: "Sridhar", department: "product" },
  { id: "alagar", name: "Alagar", department: "operations" },
  // Same person covering a second team: bookings are checked by name, so he can't be double-booked.
  { id: "sridhar-ba", name: "Sridhar", department: "business_analyst" },
];

export type Booking = {
  id: string;
  sessionId: string;
  name: string;
  email: string;
  company: string;
  productUrl: string;
  productName: string;
  goal: string;
  mode: "solo" | "assisted";
  department?: Department;
  owner?: Teammate;
  start: number; // epoch ms
  end: number;
  createdAt: number;
};

type Mem = { bookings: Map<string, Booking>; briefs: Map<string, HandoffBrief> };
const g = globalThis as { __mmBookings?: Map<string, Booking>; __mmBriefs?: Map<string, HandoffBrief> };
// Same brief map as /api/briefs/[sessionId], so the owner's invite page shows the booking details.
export const mem: Mem = { bookings: (g.__mmBookings ??= new Map()), briefs: (g.__mmBriefs ??= new Map()) };

const SLOT_MIN = 30;
const IST = 330; // minutes ahead of UTC

/** 30-minute slots, 10:00–17:30 India time, on the next 5 weekdays (from now). */
export function upcomingSlots(now = Date.now()): number[] {
  const out: number[] = [];
  const dayMs = 86_400_000;
  const istMidnight = Math.floor((now + IST * 60_000) / dayMs) * dayMs - IST * 60_000;
  for (let d = 0; out.length < 16 * 5 && d < 10; d++) {
    const day = istMidnight + d * dayMs;
    const weekday = new Date(day + IST * 60_000).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    for (let m = 10 * 60; m < 18 * 60; m += SLOT_MIN) {
      const t = day + m * 60_000;
      if (t > now + 30 * 60_000) out.push(t); // at least 30 min from now
    }
  }
  return out;
}

/** Simulated calendar: about a third of each person's slots are busy, the same way every time. */
function simulatedBusy(person: string, slot: number) {
  let h = 2166136261;
  for (const c of `${person}:${slot}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0) % 100 < 35;
}

export function isBusy(person: Teammate, slot: number) {
  if (simulatedBusy(person.name, slot)) return true;
  return [...mem.bookings.values()].some((b) => b.owner?.name === person.name && b.start === slot);
}

export function freeOwners(department: Department, slot: number) {
  return roster.filter((p) => p.department === department && !isBusy(p, slot));
}

/** Free teammate with the fewest bookings: spreads demos across the team. */
export function assignOwner(department: Department, slot: number): Teammate | undefined {
  const load = (p: Teammate) => [...mem.bookings.values()].filter((b) => b.owner?.id === p.id).length;
  return freeOwners(department, slot).sort((a, b) => load(a) - load(b))[0];
}

/** Pre-written brief, so the owner knows the prospect before the call even starts. */
export function briefFor(b: Booking): HandoffBrief {
  const brief = toBrief(b.sessionId, {
    department: b.department ?? "sales",
    question: b.goal || `Scheduled demo of ${b.productName}`,
    reason: `You own this scheduled demo (${new Date(b.start).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} IST). MetaMate runs the walkthrough; step in when needed.`,
    notes: `${b.name}${b.company ? ` from ${b.company}` : ""} booked this demo.${b.goal ? ` They want to know: ${b.goal}` : ""}`,
    product: b.productName,
    callStartedAt: b.start,
  });
  return { ...brief, member: { name: b.owner?.name ?? brief.member.name, department: brief.member.department } };
}

/** Calendar invite (.ics) that works in Google Calendar, Outlook and Apple Calendar. */
export function toIcs(b: Booking, origin: string) {
  const stamp = (t: number) =>
    new Date(t)
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d{3}/, "");
  const esc = (s: string) => s.replace(/[\;,]/g, (c) => `\\${c}`).replace(/\n/g, "\\n");
  const demoUrl = `${origin}/demo/${b.sessionId}?url=${encodeURIComponent(b.productUrl)}&name=${encodeURIComponent(b.productName)}`;
  const desc =
    `Live demo of ${b.productName}, run by MetaMate${b.owner ? ` with ${b.owner.name} (${departmentLabel[b.owner.department]})` : ""}.\n\n` +
    `Prospect link: ${demoUrl}\n` +
    (b.owner ? `Team link for ${b.owner.name}: ${origin}/join/${b.sessionId}\n` : "");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//MetaMate//Demo booking//EN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${b.id}@metamate`,
    `DTSTAMP:${stamp(b.createdAt)}`,
    `DTSTART:${stamp(b.start)}`,
    `DTEND:${stamp(b.end)}`,
    `SUMMARY:${esc(`${b.productName} demo with MetaMate`)}`,
    `DESCRIPTION:${esc(desc)}`,
    `URL:${demoUrl}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}

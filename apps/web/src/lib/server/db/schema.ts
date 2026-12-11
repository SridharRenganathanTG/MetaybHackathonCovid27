import { index, integer, jsonb, pgEnum, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

// Mirrors the call page's TranscriptLine speakers (apps/web/src/lib/demo/types.ts).
export const speaker = pgEnum("speaker", ["prospect", "agent", "human", "system"]);
// message: a spoken/typed line. handoff: the agent asked for a colleague (meta: department, reason, question).
// human_joined: the colleague arrived (meta: role). session_ended: the call ended.
export const messageKind = pgEnum("message_kind", ["message", "handoff", "human_joined", "session_ended"]);

export const demoMessages = pgTable(
  "demo_messages",
  {
    id: serial().primaryKey(),
    demoId: text("demo_id").notNull(),
    speaker: speaker().notNull(),
    name: text(),
    kind: messageKind().notNull().default("message"),
    text: text().notNull().default(""),
    meta: jsonb().$type<Record<string, unknown>>(),
    at: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("demo_messages_demo_id_at_idx").on(t.demoId, t.at)],
);

export type DemoMessage = typeof demoMessages.$inferSelect;

// A website client: the visitor behind a demo session (id = demo/session id).
export const demos = pgTable(
  "demos",
  {
    id: text().primaryKey(),
    name: text(),
    email: text(),
    company: text(),
    productUrl: text("product_url"),
    productName: text("product_name"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("demos_email_idx").on(t.email)],
);

// A scheduled demo (the web's booking flow). sessionId = the demo it will run as.
export const bookings = pgTable(
  "bookings",
  {
    id: text().primaryKey(),
    sessionId: text("session_id").notNull(),
    name: text().notNull(),
    email: text().notNull(),
    company: text().notNull().default(""),
    productUrl: text("product_url"),
    productName: text("product_name"),
    goal: text().notNull().default(""),
    mode: text({ enum: ["solo", "assisted"] }).notNull(),
    department: text(),
    ownerName: text("owner_name"),
    start: timestamp({ withTimezone: true }).notNull(),
    end: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("bookings_email_idx").on(t.email), index("bookings_session_id_idx").on(t.sessionId)],
);

// The prospect's rating from the end-of-call popup. One per demo; sending again replaces it.
export const demoFeedback = pgTable("demo_feedback", {
  demoId: text("demo_id").primaryKey(),
  rating: integer().notNull(),
  tags: text().array().notNull().default([]),
  comment: text().notNull().default(""),
  at: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

// Admin logins. password_hash = "scrypt$<saltHex>$<hashHex>" (see admin.ts). Seeded with admin/admin when empty.
export const adminUsers = pgTable("admin_users", {
  id: serial().primaryKey(),
  username: text().notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

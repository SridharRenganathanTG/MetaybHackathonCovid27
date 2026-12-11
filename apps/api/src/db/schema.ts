import { index, jsonb, pgEnum, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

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

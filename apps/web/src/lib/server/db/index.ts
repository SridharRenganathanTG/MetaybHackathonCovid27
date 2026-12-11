// Postgres (DATABASE_URL, shared apps/.env). Server only.
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";

// Created on first use, so builds don't need the database; kept on globalThis so dev reloads reuse one pool.
const g = globalThis as { __mmDb?: NodePgDatabase };
export const db = () =>
  (g.__mmDb ??= drizzle(
    z.url().parse(process.env.DATABASE_URL, { error: () => "DATABASE_URL is missing or not a URL (set it in apps/.env)" }),
  ));

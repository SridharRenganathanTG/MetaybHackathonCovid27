import { drizzle } from "drizzle-orm/node-postgres";
import { z } from "zod";

const DATABASE_URL = z.url().parse(process.env.DATABASE_URL, { error: () => "DATABASE_URL is missing or not a URL (set it in apps/.env)" });

export const db = drizzle(DATABASE_URL);

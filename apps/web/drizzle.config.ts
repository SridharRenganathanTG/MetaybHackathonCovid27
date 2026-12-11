import { existsSync } from "node:fs";
import { defineConfig } from "drizzle-kit";

// Same env files as the server: shared apps/.env, then apps/api/.env.
for (const f of ["../.env", ".env"]) if (existsSync(f)) process.loadEnvFile(f);

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/lib/server/db/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL! },
});

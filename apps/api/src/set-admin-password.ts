// Create an admin or change its password: npm run admin:set-password --workspace=apps/api -- <username> <password>
import { existsSync } from "node:fs";
import { z } from "zod";

for (const f of ["../.env", ".env"]) if (existsSync(f)) process.loadEnvFile(f);
const args = z.tuple([z.string().trim().min(1).max(200), z.string().min(8).max(1000)]).safeParse(process.argv.slice(2));
if (!args.success) {
  console.error("Usage: admin:set-password <username> <password>  (password: 8+ chars)");
  process.exit(1);
}
const [username, password] = args.data;
const [{ db }, { adminUsers }, { hashPassword }] = await Promise.all([import("./db/index.js"), import("./db/schema.js"), import("./admin.js")]);
const passwordHash = await hashPassword(password);
await db.insert(adminUsers).values({ username, passwordHash }).onConflictDoUpdate({ target: adminUsers.username, set: { passwordHash } });
console.log(`Password set for ${username}`);
process.exit(0);

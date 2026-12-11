import { existsSync } from "node:fs";

// Shared apps/.env (like apps/agent and apps/web), then apps/api/.env overrides.
for (const f of ["../.env", ".env"]) if (existsSync(f)) process.loadEnvFile(f);

const { default: app } = await import("./app.js");
const PORT = Number(process.env.PORT || 4000);

app.listen(PORT, () => {
  console.log(`MetaMate API running on port ${PORT}`);
});

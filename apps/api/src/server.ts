import { existsSync } from "node:fs";

// Shared apps/.env (like apps/agent and apps/web), then apps/api/.env. Loaded before the app module
// is imported so its configuration (discovery, DATABASE_URL) sees the values.
for (const f of ["../.env", ".env"]) if (existsSync(f)) process.loadEnvFile(f);

const { default: app, discoveryModule } = await import("./app.js");
const PORT = Number(process.env.PORT || 4000);

// Express 5 passes listen errors (e.g. EADDRINUSE) to this callback instead of throwing.
const server = app.listen(PORT, (error?: Error) => {
  if (error) {
    console.error(`MetaMate API could not listen on port ${PORT}: ${error.message}`);
    process.exit(1);
  }
  console.log(`MetaMate API running on port ${PORT}`);
  discoveryModule
    .start()
    .then((proxyUrl) => proxyUrl && console.log(`Agent browser egress proxy on ${proxyUrl} (discovery network policy)`))
    .catch((startError: unknown) => {
      console.error(`Agent egress proxy failed to start: ${startError instanceof Error ? startError.message : String(startError)}`);
      process.exit(1);
    });
});

function shutdown(signal: string): void {
  console.log(`Received ${signal}, shutting down`);
  // Force exit if graceful shutdown stalls.
  setTimeout(() => process.exit(1), 10_000).unref();
  server.close();
  discoveryModule
    .shutdown()
    .catch((error: unknown) => console.error("Discovery shutdown failed", error))
    .finally(() => process.exit(0));
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));

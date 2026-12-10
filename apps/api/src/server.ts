import "dotenv/config";
import app, { discoveryModule } from "./app.js";

const PORT = Number(process.env.PORT || 4000);

const server = app.listen(PORT, () => {
  console.log(`MetaMate API running on port ${PORT}`);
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

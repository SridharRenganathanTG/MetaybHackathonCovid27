import express from "express";
import cors from "cors";
import helmet from "helmet";
import { apiErrorHandler } from "./middleware/error-handler.js";
import { createDiscoveryModule, loadDiscoveryConfig } from "./modules/discovery/index.js";

const app = express();

/** Browser discovery engine (Phase 1). Starts lazily on first request. */
export const discoveryModule = createDiscoveryModule(loadDiscoveryConfig());

app.use(helmet());

app.use(
  cors({
    origin: process.env.FRONTEND_URL || "http://localhost:3000"
  })
);

app.use(express.json());

app.get("/api/v1/health", (_req, res) => {
  res.status(200).json({
    success: true,
    service: "MetaMate API",
    status: "healthy"
  });
});

app.use("/api/v1/discovery", discoveryModule.router);

// Demo transcripts and reports need Postgres. The db module refuses to load without DATABASE_URL,
// so it is only imported when configured; discovery keeps working without a database.
if (process.env.DATABASE_URL) {
  const { demos } = await import("./demos.js");
  app.use("/api/v1/demos", demos);
} else {
  app.use("/api/v1/demos", (_req, res) => {
    res.status(503).json({ success: false, error: "Demo recording is not configured (DATABASE_URL)" });
  });
}

app.use(apiErrorHandler);

export default app;

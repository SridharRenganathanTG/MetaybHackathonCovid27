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
    service: "MetaMate discovery",
    status: "healthy"
  });
});

app.use("/api/v1/discovery", discoveryModule.router);

// Demo transcripts, reports and admin live in the web app (apps/web/src/lib/server) since the API move.

app.use(apiErrorHandler);

export default app;

import express from "express";
import cors from "cors";
import helmet from "helmet";
import { demos } from "./demos.js";

const app = express();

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

app.use("/api/v1/demos", demos);

export default app;

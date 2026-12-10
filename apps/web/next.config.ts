import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// Shared secrets live in apps/.env (one level above this app).
const sharedEnv = path.resolve(process.cwd(), "../.env");
if (existsSync(sharedEnv)) process.loadEnvFile(sharedEnv);

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // The dev badge sat on top of the call page's mic button. Errors still show when they happen.
  devIndicators: false,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

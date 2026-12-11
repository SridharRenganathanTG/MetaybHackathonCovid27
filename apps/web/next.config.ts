import { existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import path from "node:path";
import type { NextConfig } from "next";

// Shared secrets live in apps/.env (one level above this app).
const sharedEnv = path.resolve(process.cwd(), "../.env");
if (existsSync(sharedEnv)) process.loadEnvFile(sharedEnv);

// Let other devices open the dev server: the expert's laptop or phone via this laptop's Wi-Fi IP,
// or anyone via a Cloudflare tunnel. Without this, Next blocks their page scripts in dev.
const lanIps = Object.values(networkInterfaces())
  .flat()
  .filter((i) => i && i.family === "IPv4" && !i.internal)
  .map((i) => i!.address);

const nextConfig: NextConfig = {
  allowedDevOrigins: [...lanIps, "*.trycloudflare.com"],
  /* config options here */
  cacheComponents: true,
  // The dev badge sat on top of the call page's mic button. Errors still show when they happen.
  devIndicators: false,
  partialPrefetching: true,
  // The call page records demos in the API same-origin (no CORS; works over LAN and tunnels).
  // Only /demos: admin and bookings reach the API server-side.
  rewrites: async () => [
    {
      source: "/api/v1/demos/:path*",
      destination: `${process.env.API_URL ?? "http://localhost:4000"}/api/v1/demos/:path*`,
    },
  ],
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

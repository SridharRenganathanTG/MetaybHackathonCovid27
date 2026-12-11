// Runs the web app and the agent so other laptops/phones on the same network can join calls.
// The web app is served over HTTPS (self-signed) because browsers only allow camera/mic on
// https:// or localhost.  Usage: npm run dev:lan
import { spawn } from "node:child_process";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB_PORT = "3000";
const AGENT_PORT = "4100"; // what apps/web expects by default (AGENT_URL)

const ips = Object.values(networkInterfaces())
  .flat()
  .filter((a) => a && a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254."))
  .map((a) => a.address);

const run = (name, cwd, cmd, args, env = {}) => {
  const child = spawn(cmd, args, {
    cwd: path.join(root, cwd),
    env: { ...process.env, ...env },
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  child.on("exit", (code) => {
    console.log(`[${name}] exited with code ${code}`);
    process.exit(code ?? 1);
  });
  return child;
};

const children = [
  run("web", "apps/web", "npx", ["next", "dev", "--experimental-https", "-H", "0.0.0.0", "-p", WEB_PORT], {
    AGENT_URL: `http://localhost:${AGENT_PORT}`,
  }),
  // --use-system-ca: trust the local certificate authority next dev installs, for the agent's token fetch.
  run("agent", "apps/agent", "node", ["--use-system-ca", "--watch", "--env-file-if-exists=../.env", "--env-file-if-exists=.env", "src/server.ts"], {
    PORT: AGENT_PORT,
    WEB_URL: `https://localhost:${WEB_PORT}`,
    // Join links in team invites must work on other devices.
    PUBLIC_WEB_URL: process.env.PUBLIC_WEB_URL || `https://${ips[0] ?? "localhost"}:${WEB_PORT}`,
  }),
];

const stop = () => children.forEach((c) => c.kill());
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

console.log("\nOpen from other devices on this network (accept the certificate warning once):");
for (const ip of ips) console.log(`  https://${ip}:${WEB_PORT}`);
console.log(`On this machine: https://localhost:${WEB_PORT}\n`);

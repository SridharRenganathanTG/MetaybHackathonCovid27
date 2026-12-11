// Production build on the LAN, for the demo. Run `npm run build` first.
// One HTTPS port (3000) for other devices: pages go to `next start`, voice WebSockets
// (/sessions/:id/voice) go to the agent. HTTPS because browsers only allow camera/mic on
// https:// or localhost; `next start` can't serve HTTPS itself, so this script does.
// Usage: npm run start:lan
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 3000; // what devices open
const NEXT_PORT = 3001; // next start, this machine only
const AGENT_PORT = 4100;

const certDir = path.join(root, "apps/web/certificates");
if (!existsSync(path.join(certDir, "localhost.pem"))) {
  console.error("No HTTPS certificate yet. Run `npm run dev:lan` once (it creates apps/web/certificates), then retry.");
  process.exit(1);
}
if (!existsSync(path.join(root, "apps/web/.next/BUILD_ID"))) {
  console.error("No production build yet. Run `npm run build` first.");
  process.exit(1);
}

const lanIps = () =>
  Object.values(networkInterfaces())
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
  run("web", "apps/web", "npx", ["next", "start", "-H", "127.0.0.1", "-p", String(NEXT_PORT)], {
    AGENT_URL: `http://localhost:${AGENT_PORT}`,
  }),
  run("agent", "apps/agent", "node", ["--env-file-if-exists=../.env", "--env-file-if-exists=.env", "src/server.ts"], {
    PORT: String(AGENT_PORT),
    WEB_URL: `http://localhost:${NEXT_PORT}`, // LiveKit token fetch, straight to next start
    // Join links in team invites must work on other devices.
    PUBLIC_WEB_URL: process.env.PUBLIC_WEB_URL || `https://${lanIps()[0] ?? "localhost"}:${PORT}`,
  }),
];

const server = https.createServer(
  { key: readFileSync(path.join(certDir, "localhost-key.pem")), cert: readFileSync(path.join(certDir, "localhost.pem")) },
  (req, res) => {
    const upstream = http.request(
      { host: "127.0.0.1", port: NEXT_PORT, method: req.method, path: req.url, headers: { ...req.headers, "x-forwarded-proto": "https" } },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end("The web app is still starting. Refresh in a few seconds.");
    });
    req.pipe(upstream);
  },
);

// WebSockets: the agent's voice socket goes to the agent, anything else to Next.
server.on("upgrade", (req, socket, head) => {
  const port = req.url?.startsWith("/sessions/") ? AGENT_PORT : NEXT_PORT;
  const upstream = net.connect(port, "127.0.0.1", () => {
    let raw = `${req.method} ${req.url} HTTP/1.1\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
    upstream.write(raw + "\r\n");
    upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  const close = () => { socket.destroy(); upstream.destroy(); };
  upstream.on("error", close);
  socket.on("error", close);
});

server.listen(PORT, "0.0.0.0", () => {
  const ips = lanIps();
  console.log("\nProduction build. Open from other devices on this network (accept the certificate warning once):");
  for (const ip of ips) console.log(`  https://${ip}:${PORT}`);
  console.log(`On this machine: https://localhost:${PORT}\n`);
});

const stop = () => { children.forEach((c) => c.kill()); server.close(); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

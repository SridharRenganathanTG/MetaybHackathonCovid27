import http from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A generic application behind a login (no real product): every page but /login needs a session cookie,
 * the login form posts to /session, wrong credentials keep the form on screen, and /logout ends the session.
 */
export const DEMO_USER = "demo@example.test";
export const DEMO_PASSWORD = "sample-only-Pa55";

export interface SyntheticLoginApp {
  port: number;
  origin: string;
  requests: Array<{ method: string; path: string }>;
  close(): Promise<void>;
}

const page = (title: string, main: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title} · LedgerLite</title></head>
<body><header><h2>LedgerLite</h2><nav aria-label="Main">
  <a href="/dashboard">Dashboard</a> <a href="/invoices">Invoices</a> <a href="/customers">Customers</a> <a href="/logout">Sign out</a>
</nav></header><main>${main}</main></body></html>`;

const LOGIN = (error = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in · LedgerLite</title></head>
<body><main><h1>Sign in to LedgerLite</h1>${error}
<form method="post" action="/session">
  <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username">
  <label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="current-password">
  <button type="submit">Sign in</button>
</form></main></body></html>`;

const PAGES: Record<string, string> = {
  "/dashboard": page("Dashboard", `<h1>Overview</h1><p>Outstanding invoices and cash collected this month.</p>
    <table><caption>Recent invoices</caption><thead><tr><th>Invoice</th><th>Customer</th><th>Amount</th></tr></thead>
    <tbody><tr><td>INV-7</td><td>Acme</td><td>120.00</td></tr></tbody></table>`),
  "/invoices": page("Invoices", `<h1>Invoices</h1>
    <table><caption>All invoices</caption><thead><tr><th>Invoice</th><th>Status</th><th>Due date</th></tr></thead>
    <tbody><tr><td>INV-7</td><td>Open</td><td>2026-12-30</td></tr></tbody></table>`),
  "/customers": page("Customers", `<h1>Customers</h1>
    <table><caption>Customers</caption><thead><tr><th>Name</th><th>Plan</th></tr></thead>
    <tbody><tr><td>Acme</td><td>Pro</td></tr></tbody></table>`)
};

export async function startSyntheticLoginApp(): Promise<SyntheticLoginApp> {
  const requests: SyntheticLoginApp["requests"] = [];
  const sessions = new Set<string>();
  let next = 1;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://placeholder");
    requests.push({ method: req.method ?? "GET", path: url.pathname });
    const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
    const signedIn = !!sid && sessions.has(sid);
    const html = (status: number, body: string, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
      res.end(body);
    };

    if (req.method === "POST" && url.pathname === "/session") {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        const form = new URLSearchParams(raw);
        if (form.get("email") !== DEMO_USER || form.get("password") !== DEMO_PASSWORD) {
          return html(401, LOGIN('<p role="alert">Those details did not match.</p>'));
        }
        const id = `s${next++}`;
        sessions.add(id);
        res.writeHead(303, { location: "/dashboard", "set-cookie": `sid=${id}; Path=/; HttpOnly; SameSite=Lax` });
        res.end();
      });
      return;
    }
    if (url.pathname === "/login") return html(200, LOGIN());
    if (url.pathname === "/logout") {
      if (sid) sessions.delete(sid);
      res.writeHead(302, { location: "/login" });
      return res.end();
    }
    if (url.pathname === "/") {
      res.writeHead(302, { location: signedIn ? "/dashboard" : "/login" });
      return res.end();
    }
    const body = PAGES[url.pathname];
    if (!body) return html(404, page("Not found", "<h1>Not found</h1>"));
    if (!signedIn) {
      res.writeHead(302, { location: "/login" });
      return res.end();
    }
    html(200, body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    origin: `http://allowed.test:${port}`,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}

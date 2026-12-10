import http from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Controlled synthetic website for automated tests. Pages are generic
 * HTML/JS fixtures (static, script-rendered, shadow DOM, login, challenge,
 * error and hostile pages); nothing here models a real product.
 *
 * Hostnames used by tests (all resolved by the fake resolver in test-env.ts):
 *   allowed.test / *.allowed.test -> 127.0.0.1 (authorised)
 *   other.test                    -> 127.0.0.1 (NOT authorised)
 *   internal.test                 -> 10.0.0.5  (private)
 *   metadata.test                 -> 169.254.169.254 (metadata)
 */

export interface RequestLogEntry {
  host: string;
  path: string;
}

export interface SyntheticSite {
  port: number;
  origin: string; // http://allowed.test:<port>
  requests: RequestLogEntry[];
  close(): Promise<void>;
}

const page = (title: string, body: string, head = "") =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`;

export async function startSyntheticSite(): Promise<SyntheticSite> {
  const requests: RequestLogEntry[] = [];
  let port = 0;
  const hangingResponses = new Set<http.ServerResponse>();

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://placeholder");
    requests.push({ host: String(req.headers.host ?? ""), path: url.pathname + url.search });
    const html = (status: number, body: string) => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
      res.end(body);
    };
    const other = `http://other.test:${port}`;

    switch (url.pathname) {
      case "/rich":
        return html(200, page("Synthetic Workspace", `
          <header>
            <nav aria-label="Primary">
              <a href="/dashboard">Dashboard</a>
              <a href="/reports?b=2&a=1&utm_source=newsletter">Reports</a>
              <a href="/settings">Settings</a>
              <a href="/logout">Log out</a>
            </nav>
          </header>
          <main>
            <h1>Workspace overview</h1>
            <h2 id="sec-activity">Recent activity</h2>
            <p>Some descriptive text for the page.</p>
            <a href="/dashboard#top">Dashboard again</a>
            <a href="/reports?a=1&b=2">Reports (same target)</a>
            <a href="https://external.example/docs">External docs</a>
            <a href="mailto:help@example.org">Email support</a>
            <a href="javascript:void(0)">Script link</a>
            <a href="/files/manual.pdf">Manual</a>
            <button type="button" data-testid="create-item">Create item</button>
            <button type="button" aria-label="Close panel"><svg><title>x</title></svg></button>
            <div role="button" tabindex="0">Custom action</div>
            <form id="search-form" action="/search" method="get" aria-label="Search">
              <label for="q">Search query</label>
              <input id="q" name="q" type="search" placeholder="Search…" value="prefilled-search-value">
              <button type="submit">Search</button>
            </form>
            <form id="profile" action="/profile" method="post">
              <label>Email address <input name="email" type="email" required autocomplete="email"></label>
              <label for="country">Country</label>
              <select id="country" name="country"><option>Norway</option><option selected>Sweden</option><option disabled>Mars</option></select>
              <label for="bio">Biography</label>
              <textarea id="bio" name="bio">textarea-default-content</textarea>
              <input type="checkbox" id="terms" name="terms"><label for="terms">Accept terms</label>
              <input type="hidden" name="csrf" value="csrf-token-value-123">
              <input type="submit" value="Save profile">
            </form>
            <div role="tablist" aria-label="Views">
              <button role="tab" aria-selected="true" aria-controls="panel-a">Overview</button>
              <button role="tab" aria-selected="false" aria-controls="panel-b">Details</button>
            </div>
            <table>
              <caption>Members</caption>
              <thead><tr><th>Name</th><th>Role</th><th>Status</th></tr></thead>
              <tbody><tr><td>A</td><td>B</td><td>C</td></tr><tr><td>D</td><td>E</td><td>F</td></tr></tbody>
            </table>
            <dialog id="confirm"><p>Are you sure?</p><button>Confirm</button></dialog>
            <div role="dialog" aria-modal="true" aria-label="Help" hidden>Help text</div>
          </main>`, `<meta name="description" content="A synthetic workspace used for discovery tests.">`));

      case "/spa":
        return html(200, page("Loading", `<div id="root"></div>
          <script>
            setTimeout(function () {
              document.title = "Synthetic SPA";
              var root = document.getElementById("root");
              root.innerHTML = '<nav><a href="#/home">Home</a><a href="#/settings">Settings</a><a href="#section">Jump</a></nav>' +
                '<h1>Rendered by script</h1><button>Load more</button>';
              customElements.define("x-widget", class extends HTMLElement {
                constructor() { super(); var s = this.attachShadow({ mode: "open" });
                  s.innerHTML = '<label for="n">Widget name</label><input id="n" name="widget-name"><button>Shadow action</button>'; }
              });
              root.appendChild(document.createElement("x-widget"));
            }, 300);
          </script>`));

      case "/login":
        return html(200, page("Sign in", `
          <h1>Sign in</h1>
          <form action="/session" method="post">
            <label for="u">Username</label><input id="u" name="username" autocomplete="username">
            <label for="p">Password</label><input id="p" name="password" type="password" value="hunter2-prefilled">
            <button type="submit">Sign in</button>
          </form>
          <a href="/forgot">Forgot password?</a>`));

      case "/secrets":
        return html(200, page("Secrets page", `
          <h1>API settings</h1>
          <p>Your key: sk-abcdefghijklmnopqrstuvwxyz0123456789</p>
          <p>Token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U</p>
          <a href="/reset?token=abc123secretvalue&lang=en">Reset link</a>
          <a href="/about">About</a>`));

      case "/hostile":
        return html(200, page("Hostile page", `
          <h1>Hostile</h1>
          <a href="/about">About</a>
          <img src="http://metadata.test:${port}/secret-metadata" alt="m">
          <img src="http://internal.test:${port}/secret-internal" alt="i">
          <img src="http://localhost:${port}/secret-localhost" alt="l">
          <img src="http://169.254.169.254/latest/meta-data/" alt="ip">
          <img src="${other}/secret-other" alt="o">
          <script>
            Array.prototype.push = function () { throw new Error("tampered"); };
            JSON.stringify = function () { return "tampered"; };
            alert("hello");
            window.open("${other}/popup");
            setTimeout(function () { location.href = "${other}/escape"; }, 50);
          </script>`));

      case "/captcha":
        return html(200, page("Just a moment...", `<div class="g-recaptcha" data-sitekey="test-site-key"></div><p>Checking your browser</p>`));
      case "/empty":
        return html(200, page("", ""));
      case "/status/401":
        return html(401, page("", ""));
      case "/status/401-content":
        return html(401, page("Restricted", "<h1>Members only</h1><a href='/join'>Join</a>"));
      case "/status/403":
        return html(403, page("Forbidden", "<h1>Forbidden</h1>"));
      case "/status/404":
        return html(404, page("Not found", "<h1>Not found</h1>"));
      case "/status/500":
        return html(500, page("Error", "<h1>Server error</h1>"));
      case "/redirect/allowed":
        res.writeHead(302, { location: "/rich" });
        return res.end();
      case "/redirect/unauthorised":
        res.writeHead(302, { location: `${other}/landing` });
        return res.end();
      case "/redirect/metadata":
        res.writeHead(302, { location: `http://169.254.169.254:${port}/latest/meta-data/` });
        return res.end();
      case "/redirect/internal":
        // Authorised name whose DNS answer is a private address.
        res.writeHead(302, { location: `http://internal.allowed.test:${port}/admin` });
        return res.end();
      case "/hang":
        hangingResponses.add(res);
        res.on("close", () => hangingResponses.delete(res));
        return; // never respond
      case "/slow":
        setTimeout(() => html(200, page("Slow", "<h1>Slow page</h1><a href='/a'>A</a>")), 1_500);
        return;
      case "/busy-loop":
        return html(200, page("Busy", `<h1>Busy</h1><script>setTimeout(function(){ for(;;){} }, 200);</script>`));
      case "/many-links": {
        const links = Array.from({ length: 400 }, (_, i) => `<a href="/item/${i}">Item ${i}</a>`).join("");
        return html(200, page("Many links", `<h1>Index</h1><nav>${links}</nav>`));
      }
      default:
        return html(200, page("Generic", `<h1>Generic page ${url.pathname.replace(/[^a-z0-9/-]/gi, "")}</h1>`));
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  return {
    port,
    origin: `http://allowed.test:${port}`,
    requests,
    close: async () => {
      for (const res of hangingResponses) res.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}

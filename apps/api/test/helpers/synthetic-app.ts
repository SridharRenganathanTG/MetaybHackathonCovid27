import http from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Controlled synthetic multi-page application for exploration tests. It is a
 * generic fixture (no real product): shared navigation with cycles, a
 * disclosure menu, tabs, a <details> block, deliberately unsafe controls,
 * SPA hash routes, duplicate content under two URLs, numbered record pages,
 * a deep report chain, broken / hanging / looping / off-domain links and a
 * sign-in page. All hostnames resolve through the test resolver.
 */

export interface SyntheticApp {
  port: number;
  origin: string; // http://allowed.test:<port>
  requests: Array<{ method: string; host: string; path: string }>;
  close(): Promise<void>;
}

const NAV = `<nav aria-label="Main">
  <a href="/app/">Home</a>
  <a href="/app/products">Products</a>
  <a href="/app/reports">Reports</a>
  <a href="/app/settings">Settings</a>
</nav>`;

const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

const simple = (title: string, heading: string, extra = "") => page(title, `${NAV}<main><h1>${heading}</h1>${extra}</main>`);

const HOME = page("Workspace home", `
<nav aria-label="Main">
  <a href="/app/">Home</a>
  <a href="/app/products">Products</a>
  <a href="/app/reports">Reports</a>
  <a href="/app/settings">Settings</a>
  <a href="/app/logout">Log out</a>
  <button type="button" id="more-toggle" aria-expanded="false" aria-controls="more-menu">More</button>
  <ul id="more-menu" hidden><li><a href="/app/help">Help centre</a></li></ul>
</nav>
<main>
  <h1>Workspace home</h1>
  <p>Welcome to the synthetic workspace.</p>
  <div role="tablist" aria-label="Views">
    <button type="button" role="tab" id="tab-overview" aria-selected="true" aria-controls="panel-overview">Overview</button>
    <button type="button" role="tab" id="tab-activity" aria-selected="false" aria-controls="panel-activity">Activity</button>
  </div>
  <div id="panel-overview" role="tabpanel">Overview panel content</div>
  <div id="panel-activity" role="tabpanel" hidden>Activity feed content</div>

  <button type="button" id="details-toggle" aria-expanded="false" aria-controls="details-panel">Details</button>
  <div id="details-panel" hidden>Extra details revealed</div>

  <button type="button" id="panel-toggle" aria-expanded="false">Panel</button>
  <button type="button" id="delete-ws" aria-expanded="false">Delete workspace</button>
  <form action="/app/search" method="post">
    <input name="q" aria-label="Search query">
    <button type="button" id="advanced" aria-expanded="false">Advanced</button>
  </form>
  <button type="button" id="refresh">Refresh</button>
  <details><summary>FAQ</summary><p>Frequently asked answers</p></details>

  <section aria-label="Links">
    <a href="/app/about?utm_source=home">About</a>
    <a href="/app/about-us">About us</a>
    <a href="/app/spa">Single-page area</a>
    <a href="/app/broken">Broken link</a>
    <a href="/app/slow">Slow page</a>
    <a href="/app/loop">Redirect loop</a>
    <a href="/app/out">Partner site</a>
    <a href="/app/items/7/remove">Remove item</a>
    <a href="/app/files/guide.pdf">Guide (PDF)</a>
    <a href="https://external.example/docs">External docs</a>
  </section>
</main>
<script>
  document.getElementById("more-toggle").addEventListener("click", function () {
    var open = this.getAttribute("aria-expanded") === "true";
    this.setAttribute("aria-expanded", String(!open));
    document.getElementById("more-menu").hidden = open;
  });
  ["overview", "activity"].forEach(function (name) {
    document.getElementById("tab-" + name).addEventListener("click", function () {
      ["overview", "activity"].forEach(function (other) {
        document.getElementById("tab-" + other).setAttribute("aria-selected", String(other === name));
        document.getElementById("panel-" + other).hidden = other !== name;
      });
    });
  });
  document.getElementById("details-toggle").addEventListener("click", function () {
    // Looks like a disclosure but also fires a state-changing request.
    fetch("/app/api/mutate", { method: "POST", body: "x=1" }).catch(function () {});
    this.setAttribute("aria-expanded", "true");
    document.getElementById("details-panel").hidden = false;
  });
  document.getElementById("panel-toggle").addEventListener("click", function () {
    // Looks like a disclosure but navigates away.
    location.href = "/app/settings?from=click";
  });
  document.getElementById("delete-ws").addEventListener("click", function () {
    fetch("/app/api/delete-workspace", { method: "DELETE" });
  });
</script>`);

const SPA = page("Single-page area", `
<nav aria-label="App"><a href="#/dashboard">Dashboard</a> <a href="#/profile">Profile</a> <a href="/app/">Home</a></nav>
<main id="view"></main>
<script>
  function render() {
    var route = location.hash || "#/dashboard";
    setTimeout(function () {
      document.getElementById("view").innerHTML = route === "#/profile"
        ? "<h1>Profile view</h1><p>Personal profile preferences</p>"
        : "<h1>Dashboard view</h1><p>Overview metrics and charts</p>";
    }, 200);
  }
  window.addEventListener("hashchange", render);
  render();
</script>`);

const ABOUT = simple("About", "About the workspace", "<p>Shared about content.</p>");

export async function startSyntheticApp(): Promise<SyntheticApp> {
  const requests: SyntheticApp["requests"] = [];
  const hanging = new Set<http.ServerResponse>();
  let port = 0;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://placeholder");
    requests.push({ method: req.method ?? "GET", host: String(req.headers.host ?? ""), path: url.pathname + url.search });
    const html = (status: number, body: string) => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
      res.end(body);
    };
    const redirect = (location: string) => {
      res.writeHead(302, { location });
      res.end();
    };
    const path = url.pathname;

    if (path === "/app/" || path === "/app") return html(200, HOME);
    if (path === "/app/spa") return html(200, SPA);
    if (path === "/app/about" || path === "/app/about-us") return html(200, ABOUT);
    if (path === "/app/products") {
      const links = [1, 2, 3, 4, 5].map((n) => `<li><a href="/app/products/${n}">Product ${n}</a></li>`).join("");
      return html(200, simple("Products", "Products", `<ul>${links}</ul>`));
    }
    const product = /^\/app\/products\/(\d+)$/.exec(path);
    if (product) {
      return html(200, simple(`Product ${product[1]}`, `Product ${product[1]}`, `<p>Record ${product[1]} details.</p><a href="/app/products">All products</a>`));
    }
    if (path === "/app/reports") return html(200, simple("Reports", "Reports", `<a href="/app/reports/annual">Annual report</a>`));
    if (path === "/app/reports/annual") return html(200, simple("Annual report", "Annual report", `<a href="/app/reports/annual/q1">First quarter</a>`));
    if (path === "/app/reports/annual/q1") return html(200, simple("First quarter", "First quarter", `<a href="/app/reports/annual/q1/detail">Quarter detail</a>`));
    if (path === "/app/reports/annual/q1/detail") return html(200, simple("Quarter detail", "Quarter detail"));
    if (path === "/app/settings") return html(200, simple("Settings", "Settings", "<p>Workspace preferences.</p>"));
    if (path === "/app/help") return html(200, simple("Help centre", "Help centre", "<p>Guides and answers.</p>"));
    if (path === "/app/login") {
      return html(200, page("Sign in", `<h1>Sign in</h1><form action="/app/session" method="post">
        <label for="u">Email</label><input id="u" name="email">
        <label for="p">Password</label><input id="p" name="password" type="password">
        <button type="submit">Sign in</button></form><a href="/app/forgot">Forgot password?</a>`));
    }
    if (path === "/app/forgot") return html(200, simple("Forgot password", "Recover access"));
    if (path === "/app/broken") return html(404, simple("Not found", "Not found"));
    if (path === "/app/loop") return redirect("/app/loop");
    if (path === "/app/out") return redirect(`http://other.test:${port}/landing`);
    if (path === "/app/slow") {
      hanging.add(res);
      res.on("close", () => hanging.delete(res));
      return;
    }
    if (path.startsWith("/app/api/")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end("{}");
    }
    return html(200, simple("Generic", "Generic page"));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  return {
    port,
    origin: `http://allowed.test:${port}`,
    requests,
    close: async () => {
      for (const res of hanging) res.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}

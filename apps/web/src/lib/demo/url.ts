// URL helpers shared by the browser and the server (no browser-only imports here).

/** "https://www.notion.so/" → "Notion". Used for the product's display name. */
export function nameFromUrl(url: string) {
  if (/stockpilot/i.test(url)) return "StockPilot";
  try {
    const u = new URL(url);
    // Prefer the first path segment (demo.playwright.dev/todomvc → "Todomvc"), else the main domain name.
    const segment = u.pathname.split("/").find(Boolean);
    const parts = u.hostname.replace(/^www\./, "").split(".");
    const word = segment ?? (parts.length > 1 ? parts.at(-2)! : parts[0]);
    if (!word || u.hostname === "localhost" || /^[\d.]+$/.test(u.hostname))
      return segment ? cap(segment) : "the product";
    return cap(word);
  } catch {
    return "the product";
  }
}

function cap(word: string) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** A URL the agent's browser can open: http(s) only. Adds https:// when it's missing. */
export function normalizeUrl(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!u.hostname.includes(".") && u.hostname !== "localhost") return null;
    return u.href;
  } catch {
    return null;
  }
}

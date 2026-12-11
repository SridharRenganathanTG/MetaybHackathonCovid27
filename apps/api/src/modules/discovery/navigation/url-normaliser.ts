/**
 * Canonicalisation of navigation URLs so that equivalent targets collapse to
 * one entry. Pure functions: no network access.
 */

const TRACKING_PARAMETERS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "yclid",
  "mc_cid",
  "mc_eid",
  "_ga",
  "_gl",
  "_hsenc",
  "_hsmi",
  "igshid"
]);

export type NormalisationResult =
  | { ok: true; url: URL }
  | { ok: false; reason: "unparsable" | "non_http_scheme" | "embedded_credentials"; scheme?: string };

/** Hash fragments that represent client-side routes (Angular/Vue/React hash routers). */
export function isHashRoute(hash: string): boolean {
  return /^#!?\//.test(hash);
}

export function normaliseNavigationUrl(raw: string, baseUrl: string): NormalisationResult {
  let url: URL;
  try {
    url = new URL(raw, baseUrl);
  } catch {
    return { ok: false, reason: "unparsable" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: "non_http_scheme", scheme: url.protocol.replace(/:$/, "") };
  }
  if (url.username || url.password) return { ok: false, reason: "embedded_credentials" };

  url.hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!isHashRoute(url.hash)) url.hash = "";

  for (const name of [...new Set(url.searchParams.keys())]) {
    if (name.toLowerCase().startsWith("utm_") || TRACKING_PARAMETERS.has(name.toLowerCase())) {
      url.searchParams.delete(name);
    }
  }
  url.searchParams.sort();
  // URLSearchParams.sort() re-serialises; drop a dangling "?" left by deletions.
  if (url.search === "?") url.search = "";
  url.pathname = url.pathname.replace(/\/{2,}/g, "/");
  return { ok: true, url };
}

/** Whether two URLs refer to the same document (ignores non-route fragments). */
export function isSameDocument(a: URL, b: URL): boolean {
  const left = new URL(a.href);
  const right = new URL(b.href);
  if (!isHashRoute(left.hash)) left.hash = "";
  if (!isHashRoute(right.hash)) right.hash = "";
  return left.href === right.href;
}

const STATE_CHANGING = /\b(?:log[\s_-]?out|sign[\s_-]?out|log[\s_-]?off|delete|remove|destroy|unsubscribe|deactivate|revoke|disconnect|cancel[\s_-]?(?:account|subscription|order))\b/i;

/** Heuristic for links that a future explorer must not follow automatically. */
export function looksStateChanging(url: URL, label: string): boolean {
  let path = url.pathname + url.search;
  try {
    path = decodeURIComponent(path);
  } catch {
    // malformed percent-encoding: match against the raw form
  }
  path = path.replace(/[/?&=]/g, " ");
  return STATE_CHANGING.test(path) || STATE_CHANGING.test(label);
}

const DOWNLOAD_EXTENSION = /\.(?:pdf|zip|gz|tgz|rar|7z|exe|msi|dmg|pkg|deb|rpm|apk|iso|csv|xlsx?|docx?|pptx?|mp4|mp3|mov|avi)$/i;

export function looksLikeDownload(url: URL): boolean {
  return DOWNLOAD_EXTENSION.test(url.pathname);
}

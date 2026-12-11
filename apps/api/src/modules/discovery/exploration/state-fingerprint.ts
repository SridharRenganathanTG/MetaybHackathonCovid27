import { createHash } from "node:crypto";
import type { RawExtraction } from "../discovery.schemas.js";
import type { ObservationSet } from "../extraction/observation-builder.js";
import { REDACTED } from "../extraction/sanitize.js";
import { isHashRoute, normaliseNavigationUrl } from "../navigation/url-normaliser.js";

/**
 * Application-state identity.
 *
 * A URL is not a state: different URLs can render the same state (tracking
 * or ordering query variations, trailing aliases) and one URL can render many
 * (tabs, disclosures, client-side routing without URL changes). States are
 * therefore identified by a fingerprint of what is rendered: title, heading
 * outline, navigation structure, tab/disclosure state, open dialogs, form
 * shape, visible link labels and the visible text, with volatile tokens
 * (numbers, dates, times, UUIDs, hex ids, redacted values) normalised away.
 * The URL is deliberately excluded.
 */

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const HEX_ID = /\b(?=[0-9a-f]*\d)[0-9a-f]{8,}\b/gi;
const ISO_DATE_TIME = /\b\d{4}-\d{2}-\d{2}(?:[t\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})?)?\b/gi;
const CLOCK_TIME = /\b\d{1,2}:\d{2}(?::\d{2})?\s?(?:am|pm)?\b/gi;
const RELATIVE_TIME = /\b(?:just now|\d+\s*(?:s|sec|secs|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?|mo|months?|y|years?)\s+ago)\b/gi;
const NUMBER = /\d+(?:[.,]\d+)*/g;

/**
 * Normalises volatile tokens. With `keepNumbers` (used for titles and
 * headings) plain numbers are kept because they usually identify the record
 * being shown ("Invoice 1042"), while timestamps and opaque ids are still
 * removed. Body text drops all numbers (counters, prices, totals).
 */
export function normaliseVolatileText(value: string, keepNumbers = false): string {
  let text = value
    .split(REDACTED)
    .join(" ")
    .toLowerCase()
    .replace(UUID, "#")
    .replace(ISO_DATE_TIME, "#")
    .replace(CLOCK_TIME, "#")
    .replace(RELATIVE_TIME, "#")
    .replace(HEX_ID, "#");
  if (!keepNumbers) text = text.replace(NUMBER, "#");
  return text.replace(/\s+/g, " ").trim();
}

export function fingerprintState(raw: RawExtraction, observations: ObservationSet): string {
  const n = (value: string) => normaliseVolatileText(value);
  const identity = (value: string) => normaliseVolatileText(value, true);
  const sortedUnique = (values: string[]) => [...new Set(values.filter(Boolean))].sort();

  const material = {
    title: identity(raw.title),
    headings: observations.headings.map((h) => `${h.level}:${identity(h.accessibleName)}`),
    navigation: observations.menus.map((m) => [n(m.accessibleName), ...m.items.map((i) => n(i.label))].join("|")),
    tabs: observations.tabs.map((t) => `${n(t.accessibleName)}=${t.selected}`),
    disclosures: observations.buttons
      .filter((b) => b.expanded !== null)
      .map((b) => `${n(b.accessibleName)}=${b.expanded}`),
    dialogs: observations.dialogs.filter((d) => d.open || d.visible).map((d) => n(d.accessibleName)),
    forms: observations.forms.map((f) => `${f.method}:${f.fieldObservationIds.length}`),
    fields: sortedUnique(observations.inputs.filter((i) => i.visible).map((i) => `${i.inputType}:${n(i.accessibleName)}`)),
    links: sortedUnique(observations.links.filter((l) => l.visible).map((l) => n(l.accessibleName))).slice(0, 200),
    text: n(raw.textSample)
  };
  return createHash("sha256").update(JSON.stringify(material)).digest("hex").slice(0, 24);
}

/** Canonical key used to de-duplicate URLs (hash routes kept, plain fragments dropped). */
export function urlKey(url: URL): string {
  const normalised = normaliseNavigationUrl(url.href, url.href);
  return normalised.ok ? normalised.url.href : url.href;
}

const OPAQUE_SEGMENT = /^(?:\d+|[0-9a-f]{8,}|[0-9a-f]{8}-[0-9a-f-]{27,}|[A-Za-z0-9_-]{24,})$/i;

function patternPath(path: string): string {
  return path
    .split("/")
    .map((segment) => (OPAQUE_SEGMENT.test(segment) ? ":id" : segment.toLowerCase()))
    .join("/");
}

/**
 * Pattern used to bound "infinite" navigation (pagination, calendars,
 * per-record pages): opaque path segments become ":id" and query values are
 * dropped, keeping only the sorted parameter names.
 */
export function urlPattern(url: URL): string {
  const keys = [...new Set(url.searchParams.keys())].sort().join("&");
  const hash = isHashRoute(url.hash) ? `#${patternPath(url.hash.slice(1))}` : "";
  return `${url.origin}${patternPath(url.pathname)}${keys ? `?${keys}` : ""}${hash}`;
}

export function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

import type { RawElement, RawLocator } from "../discovery.schemas.js";
import type { LocatorCandidate } from "../discovery.types.js";
import { REDACTED, type Sanitizer } from "./sanitize.js";

/**
 * Converts raw locator observations into ranked locator candidates. No
 * product-specific selectors: candidates derive only from generic signals
 * (test ids, ARIA role + accessible name, labels, stable ids, names, paths).
 */

const STRATEGY_STABILITY: Record<RawLocator["strategy"], LocatorCandidate["stability"]> = {
  testId: "high",
  role: "high",
  label: "high",
  placeholder: "medium",
  text: "medium",
  css: "medium",
  cssPath: "low"
};

const STABILITY_RANK = { high: 0, medium: 1, low: 2 } as const;

const VALID_ROLE = /^[a-z]{2,30}$/;

function key(strategy: string, ...parts: string[]): string {
  return `${strategy}\u0000${parts.join("\u0000")}`;
}

/**
 * Counts how often each role/label/placeholder/text value occurs among the
 * visible extracted elements, to estimate uniqueness of semantic locators.
 */
export function buildSemanticIndex(elements: readonly RawElement[]): Map<string, number> {
  const index = new Map<string, number>();
  for (const element of elements) {
    if (!element.visible) continue;
    for (const locator of element.locators) {
      if (locator.strategy === "testId" || locator.strategy === "css" || locator.strategy === "cssPath") continue;
      const k = key(locator.strategy, locator.role ?? "", locator.value);
      index.set(k, (index.get(k) ?? 0) + 1);
    }
  }
  return index;
}

function playwrightExpression(strategy: RawLocator["strategy"], value: string, role?: string): string {
  const v = JSON.stringify(value);
  switch (strategy) {
    case "role":
      return `page.getByRole(${JSON.stringify(role)}, { name: ${v}, exact: true })`;
    case "label":
      return `page.getByLabel(${v}, { exact: true })`;
    case "placeholder":
      return `page.getByPlaceholder(${v}, { exact: true })`;
    case "text":
      return `page.getByText(${v}, { exact: true })`;
    default:
      return `page.locator(${v})`;
  }
}

export function buildLocatorCandidates(
  element: RawElement,
  semanticIndex: Map<string, number>,
  sanitizer: Sanitizer
): LocatorCandidate[] {
  const candidates: LocatorCandidate[] = [];
  const seen = new Set<string>();

  for (const raw of element.locators) {
    const isCss = raw.strategy === "testId" || raw.strategy === "css" || raw.strategy === "cssPath";
    const value = sanitizer.text(raw.value, 300);
    // A redacted or truncated value would no longer locate the element.
    if (!value || value.includes(REDACTED) || value !== raw.value.trim()) continue;
    if (raw.strategy === "role" && (!raw.role || !VALID_ROLE.test(raw.role))) continue;

    const selector = isCss ? raw.selector ?? undefined : undefined;
    if (isCss && (!selector || selector.length > 300 || sanitizer.text(selector, 300) !== selector)) continue;
    // e.g. a[href="/reset?token=..."]: the selector itself would disclose the secret.
    if (sanitizer.hasSensitiveUrlParameter(selector ?? value)) continue;

    let unique: boolean | null;
    if (isCss) {
      unique = raw.count === undefined || raw.count < 0 ? null : raw.count === 1;
    } else if (!element.visible) {
      unique = null;
    } else {
      unique = (semanticIndex.get(key(raw.strategy, raw.role ?? "", raw.value)) ?? 0) === 1;
    }

    const dedupeKey = key(raw.strategy, raw.role ?? "", selector ?? value);
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    let stability = STRATEGY_STABILITY[raw.strategy];
    if (unique === false && stability === "high") stability = "medium";

    const candidate: LocatorCandidate = {
      strategy: raw.strategy,
      value,
      playwright: playwrightExpression(raw.strategy, selector ?? value, raw.role ?? undefined),
      stability,
      unique
    };
    if (raw.strategy === "role" && raw.role) candidate.role = raw.role;
    if (selector) candidate.selector = selector;
    candidates.push(candidate);
  }

  return candidates.sort(
    (a, b) =>
      STABILITY_RANK[a.stability] - STABILITY_RANK[b.stability] ||
      Number(b.unique === true) - Number(a.unique === true)
  );
}

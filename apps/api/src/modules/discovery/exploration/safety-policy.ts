import type { LocatorCandidate } from "../discovery.types.js";
import { looksLikeDownload, looksStateChanging } from "../navigation/url-normaliser.js";
import type { InteractionAction } from "./exploration.types.js";

/**
 * Deterministic safety policy for exploration.
 *
 * Interactions are ALLOW-listed by structure, not by wording: only elements
 * whose ARIA semantics declare a pure UI-state change are eligible
 *   - a tab (role="tab") that is not selected            -> switch_tab
 *   - a disclosure control with aria-expanded="false"   -> expand
 *   - the <summary> of a closed <details>                -> expand
 * Everything else is blocked as "unknown_action". On top of the structural
 * allow-list, deny rules always win: elements inside forms, disabled or hidden
 * elements, and anything whose name/test id/id suggests a side effect.
 *
 * At runtime the request guard additionally blocks every non-GET request and
 * cancels any navigation the click triggers (see request-guard.ts).
 */

export type InteractionBlockReason =
  | "not_visible"
  | "disabled"
  | "form_control"
  | "risky_label"
  | "already_selected"
  | "already_expanded"
  | "unknown_action"
  | "no_stable_locator";

export interface InteractionCandidate {
  elementType: "button" | "menuitem" | "tab";
  tagName: string;
  role: string | null;
  accessibleName: string;
  visible: boolean;
  disabled: boolean;
  formObservationId: string | null;
  expanded: boolean | null;
  selected: boolean | null;
  locatorCandidates: LocatorCandidate[];
}

export type InteractionDecision =
  | { allowed: true; action: InteractionAction; locator: LocatorCandidate }
  | { allowed: false; reason: InteractionBlockReason };

/**
 * Words describing actions with side effects. Applied as a deny-list to the
 * accessible name and to test-id / id values, and never used to allow.
 */
const RISKY_ACTION =
  /\b(?:delete|remove|destroy|erase|purge|drop|wipe|log[\s_-]?out|sign[\s_-]?out|log[\s_-]?off|pay|payment|checkout|check[\s_-]?out|buy|purchase|order|subscribe|unsubscribe|donate|submit|save|send|post|publish|share|invite|upload|import|apply|approve|reject|deny|confirm|accept|decline|transfer|withdraw|deposit|refund|cancel|archive|restore|reset|revoke|disable|enable|deactivate|activate|suspend|ban|block|unblock|create|add|new|edit|update|rename|move|copy|duplicate|merge|assign|grant|promote|demote|run|execute|deploy|start|stop|restart|sync|install|uninstall|connect|disconnect|book|reserve|vote|like|follow|unfollow|report|flag|close\s+account)\b/i;

/**
 * Locator strategies precise enough to click, in order of preference. The
 * interaction happens right after extraction, so unique structural selectors
 * are the most deterministic; text-only matches are never used.
 */
const CLICKABLE_STRATEGY_ORDER = ["testId", "css", "role", "label", "cssPath"] as const;

/** True when free text names an action with likely side effects (deny-list lexicon). */
export function mentionsRiskyAction(value: string): boolean {
  return RISKY_ACTION.test(value);
}

export function hasRiskyWording(candidate: Pick<InteractionCandidate, "accessibleName" | "locatorCandidates">): boolean {
  if (RISKY_ACTION.test(candidate.accessibleName)) return true;
  return candidate.locatorCandidates.some(
    (locator) =>
      (locator.strategy === "testId" || (locator.strategy === "css" && locator.value.startsWith("#"))) &&
      RISKY_ACTION.test(locator.value.replace(/[-_#[\]="]/g, " "))
  );
}

export function chooseLocator(locators: readonly LocatorCandidate[], tagName = ""): LocatorCandidate | null {
  // Chromium exposes <summary> without a button role, so role locators cannot resolve it.
  const roleUsable = tagName !== "summary";
  for (const strategy of CLICKABLE_STRATEGY_ORDER) {
    if (strategy === "role" && !roleUsable) continue;
    const match = locators.find((locator) => locator.strategy === strategy && locator.unique === true);
    if (match) return match;
  }
  return null;
}

export function evaluateInteraction(candidate: InteractionCandidate): InteractionDecision {
  if (!candidate.visible) return { allowed: false, reason: "not_visible" };
  if (candidate.disabled) return { allowed: false, reason: "disabled" };
  if (hasRiskyWording(candidate)) return { allowed: false, reason: "risky_label" };

  // Any control inside a form may submit it (a <button> without type defaults to submit),
  // whatever role it declares.
  if (candidate.formObservationId !== null) return { allowed: false, reason: "form_control" };

  let action: InteractionAction | null = null;
  if (candidate.elementType === "tab" || candidate.role === "tab") {
    if (candidate.selected === true) return { allowed: false, reason: "already_selected" };
    action = "switch_tab";
  } else {
    if (candidate.expanded === true) return { allowed: false, reason: "already_expanded" };
    if (candidate.expanded === false) action = "expand";
  }
  if (!action) return { allowed: false, reason: "unknown_action" };

  const locator = chooseLocator(candidate.locatorCandidates, candidate.tagName);
  if (!locator) return { allowed: false, reason: "no_stable_locator" };
  return { allowed: true, action, locator };
}

/* ------------------------------------------------------------------------- */
/* Navigation targets                                                         */
/* ------------------------------------------------------------------------- */

export type TargetDecision =
  | { allowed: true }
  | { allowed: false; reason: "unsafe_target" | "download" | "sensitive_parameters" };

/** Query parameters that typically select a server-side action on GET. */
const ACTION_PARAMETERS = /^(?:action|do|cmd|command|op|operation|method|task|_method|delete|remove)$/i;

const RISKY_PATH =
  /\b(?:confirm|verify|verification|activate|approve|reject|checkout|pay|payment|purchase|add[\s_-]?to[\s_-]?cart|cart[\s/_-]?add|reset[\s_-]?password|password[\s/_-]?reset|unsubscribe|opt[\s_-]?out|impersonate|sudo|token|magic[\s_-]?link|callback|oauth|sso|saml)\b/i;

/**
 * GET requests can have side effects too. A target is skipped when its URL or
 * label suggests a state change, it is a download, or it carries credentials
 * or tokens (already redacted by the sanitiser).
 */
export function evaluateNavigationTarget(url: URL, labels: readonly string[], likelyDownload: boolean): TargetDecision {
  if (url.href.includes("REDACTED")) return { allowed: false, reason: "sensitive_parameters" };
  if (likelyDownload || looksLikeDownload(url)) return { allowed: false, reason: "download" };
  if (labels.some((label) => looksStateChanging(url, label)) || looksStateChanging(url, "")) {
    return { allowed: false, reason: "unsafe_target" };
  }
  let path = `${url.pathname} ${url.hash}`;
  try {
    path = decodeURIComponent(path);
  } catch {
    // keep raw
  }
  if (RISKY_PATH.test(path.replace(/[/?&=#]/g, " "))) return { allowed: false, reason: "unsafe_target" };
  for (const name of url.searchParams.keys()) {
    if (ACTION_PARAMETERS.test(name)) return { allowed: false, reason: "unsafe_target" };
  }
  return { allowed: true };
}

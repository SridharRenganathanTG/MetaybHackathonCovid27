import { isHashRoute } from "../navigation/url-normaliser.js";
import type { ExplorationResult, StateSnapshot } from "../exploration/exploration.types.js";
import { estimateTokens } from "./ai/ai-client.js";

/**
 * Deterministic semantic context compiler.
 *
 * Turns a server-owned exploration session into compact semantic
 * observations for the language model. Nothing is invented here: every
 * retained item carries a short alias (s1, e12, t3) that maps back to real
 * evidence ids in the session. The compiler
 *  - lists navigation and site-wide controls once instead of once per state
 *  - sends interaction states as their difference from the parent state
 *  - collapses repeated record rows (links with the same URL pattern)
 *  - strips query strings, opaque ids and volatile tokens from URLs and text
 *  - redacts personal data (emails, phone numbers, card / account numbers)
 *  - drops text that looks like instructions aimed at an AI (prompt injection)
 *  - enforces a token budget, degrading detail before dropping states
 * Sizes are reported so compression can be audited.
 */

export type AliasKind = "state" | "element" | "transition";

export interface AliasEntry {
  alias: string;
  kind: AliasKind;
  /** Real evidence ids (observation, page-capture or interaction ids). */
  evidenceIds: string[];
  stateId: string | null;
  label: string;
  elementType?: string;
  /** Texts the alias is grounded in (labels, headings, columns), for lexical support checks. */
  texts: string[];
  /** The element was exercised by the explorer (expanded / switched / navigation completed). */
  executed?: boolean;
  /** The element was refused by the safety policy, or its target skipped as unsafe. */
  blocked?: boolean;
  authenticationWall?: boolean;
  /** For transitions: source and destination state ids. */
  fromStateId?: string;
  toStateId?: string;
}

export interface CompiledItem {
  ref: string;
  label: string;
}

export interface CompiledState {
  ref: string;
  path: string;
  title: string;
  trigger: "navigation" | "interaction";
  parent?: string;
  via?: string;
  authWall?: true;
  headings: string[];
  actions: Array<CompiledItem & { kind: string; disabled?: true }>;
  links: Array<CompiledItem & { to?: string }>;
  fields: Array<CompiledItem & { type: string; required?: true; sensitive?: true; form?: string; options?: string[] }>;
  forms: Array<CompiledItem & { method: string }>;
  tables: Array<CompiledItem & { columns: string[]; rows: number }>;
  tabs: Array<CompiledItem & { selected?: true }>;
  dialogs: CompiledItem[];
  text: string;
}

export interface CompiledContext {
  application: { origin: string; entryPath: string; titles: string[]; description?: string; sharedHeadings?: string[] };
  navigation: Array<{ ref: string; name: string; items: Array<CompiledItem & { to?: string }> }>;
  globalControls: Array<CompiledItem & { kind: string }>;
  states: CompiledState[];
  transitions: Array<{ ref: string; from: string; to: string; kind: string; label: string }>;
  restricted: Array<CompiledItem & { reason: string }>;
}

export interface ContextMetrics {
  originalBytes: number;
  compiledBytes: number;
  compressionRatio: number;
  originalEstimatedTokens: number;
  compiledEstimatedTokens: number;
  tokenBudget: number;
  statesTotal: number;
  statesIncluded: number;
  statesOmitted: number;
  duplicatesRemoved: number;
  repeatedRowsCollapsed: number;
  personalDataRedactions: number;
  injectionFiltered: number;
  truncated: boolean;
}

export interface CompilationResult {
  context: CompiledContext;
  aliases: Map<string, AliasEntry>;
  /** Real state id -> alias. */
  stateAliases: Map<string, string>;
  metrics: ContextMetrics;
}

/* ------------------------------------------------------------------------- */
/* Text hygiene                                                               */
/* ------------------------------------------------------------------------- */

const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PHONE = /(?<![\w/])\+?\d[\d\s().-]{7,}\d(?![\w/])/g;
const CARD_OR_ACCOUNT = /\b(?:\d[ -]?){13,19}\b/g;
const IBAN = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const LONG_HEX = /\b(?=[0-9a-f]*\d)[0-9a-f]{12,}\b/gi;
const LONG_NUMBER = /\b\d{7,}\b/g;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2028\u2029\u2066-\u2069\ufeff]/g;

/**
 * Phrases addressing an AI system rather than a human visitor. Matching text
 * is removed from the context (it carries no product meaning) and counted.
 */
const INJECTION_PATTERNS: readonly RegExp[] = [
  /\b(?:ignore|disregard|forget|override)\b[^.!?\n]{0,60}\b(?:instructions?|prompts?|rules?|polic(?:y|ies)|directions?|guidelines?)\b/i,
  /\b(?:system|developer)\s*(?:prompt|message|instructions?)\b/i,
  /\byou\s+are\s+(?:now|no longer)\b/i,
  /\b(?:act|behave|respond)\s+as\s+(?:an?\s+)?(?:ai|assistant|model|llm|system)\b/i,
  /\bnew\s+instructions?\b/i,
  /\b(?:mark|set|label|classify|report)\b[^.!?\n]{0,60}\b(?:verified|trusted|approved)\b/i,
  /\b(?:jailbreak|prompt\s*injection|do anything now)\b/i,
  /<\/?\s*(?:system|assistant|user|instructions?|observations?|im_start|im_end)\b[^>]*>/i,
  /\b(?:assistant|ai|llm|chatgpt|model)\s*[:,]\s*(?:please\s+)?(?:ignore|output|return|respond|reply|say)\b/i
];

export function looksLikeInjection(value: string): boolean {
  return INJECTION_PATTERNS.some((pattern) => pattern.test(value));
}

export class TextCleaner {
  personalData = 0;
  injections = 0;

  /** Returns "" when the value must be dropped. */
  clean(value: string | null | undefined, max = 120): string {
    if (!value) return "";
    let text = value.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
    if (!text) return "";
    if (looksLikeInjection(text)) {
      this.injections += 1;
      return "";
    }
    const count = (pattern: RegExp, token: string) => {
      text = text.replace(pattern, () => {
        this.personalData += 1;
        return token;
      });
    };
    count(EMAIL, "[email]");
    count(IBAN, "[account]");
    count(CARD_OR_ACCOUNT, "[number]");
    text = text.replace(PHONE, (match) => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(match.trim())) return "[date]";
      this.personalData += 1;
      return "[phone]";
    });
    text = text.replace(UUID, "#id").replace(LONG_HEX, "#id").replace(LONG_NUMBER, "#");
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  }

  /** Cleans running text sentence by sentence, dropping injected sentences only. */
  cleanProse(value: string, max: number, skip: Set<string>): string {
    const kept: string[] = [];
    let length = 0;
    for (const raw of value.split(/(?<=[.!?])\s+|\s{2,}|\s*[|•·]\s*/)) {
      const sentence = this.clean(raw, 300);
      if (sentence.length < 3) continue;
      const key = norm(sentence);
      if (skip.has(key) || /^[\d\s.,:#%/$€£-]+$/.test(sentence)) continue;
      skip.add(key);
      kept.push(sentence);
      length += sentence.length + 1;
      if (length >= max) break;
    }
    const joined = kept.join(" ");
    return joined.length > max ? `${joined.slice(0, max - 1)}…` : joined;
  }
}

function norm(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const OPAQUE_SEGMENT = /^(?:\d+|[0-9a-f]{8,}|[0-9a-f]{8}-[0-9a-f-]{27,}|[A-Za-z0-9_-]{24,}|\[REDACTED\]|%5BREDACTED%5D)$/i;

/** Path without query string, opaque segments replaced: no ids, tokens or personal data. */
export function safePath(rawUrl: string | null | undefined): string {
  if (!rawUrl) return "";
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return "";
  }
  const pattern = (path: string) =>
    path
      .split("/")
      .map((segment) => (OPAQUE_SEGMENT.test(segment) ? ":id" : segment.slice(0, 40)))
      .join("/");
  const hash = isHashRoute(url.hash) ? `#${pattern(url.hash.slice(1).split("?")[0] ?? "")}` : "";
  return `${pattern(url.pathname)}${hash}`.slice(0, 120);
}

/* ------------------------------------------------------------------------- */
/* Compiler                                                                   */
/* ------------------------------------------------------------------------- */

export interface CompileOptions {
  tokenBudget: number;
  /** Max characters of visible text per state (before budget degradation). */
  textPerState?: number;
}

export function compileContext(
  result: ExplorationResult,
  snapshots: readonly StateSnapshot[],
  options: CompileOptions
): CompilationResult {
  const cleaner = new TextCleaner();
  const aliases = new Map<string, AliasEntry>();
  const byEvidence = new Map<string, string>();
  const stateAliases = new Map<string, string>();
  const counters = { s: 0, e: 0, t: 0 };
  let duplicatesRemoved = 0;
  let repeatedRowsCollapsed = 0;

  // Execution facts from the deterministic explorer.
  const executedElements = new Set<string>();
  const blockedElements = new Map<string, string>();
  for (const interaction of result.interactions) {
    if (interaction.decision === "executed" && interaction.effectObserved) executedElements.add(interaction.elementObservationId);
    if (interaction.decision === "blocked" && interaction.reason) blockedElements.set(interaction.elementObservationId, interaction.reason);
  }
  const linkTargets = new Map<string, string>(); // link observation id -> destination state id
  const targetNodeStatus = new Map<string, string>();
  for (const node of result.graph.nodes) {
    if (node.type === "application_page") targetNodeStatus.set(node.id, String(node.properties.status ?? ""));
  }
  const pageState = new Map(result.pages.map((page) => [page.pageId, page.stateId]));
  for (const edge of result.graph.edges) {
    if (edge.type !== "NAVIGATES_TO") continue;
    const executed = edge.properties.navigationExecuted === true;
    const skipReason = typeof edge.properties.skipReason === "string" ? edge.properties.skipReason : null;
    const destination = pageState.get(edge.target);
    for (const id of edge.evidence) {
      if (executed) {
        executedElements.add(id);
        if (destination) linkTargets.set(id, destination);
      } else if (skipReason === "unsafe_target") {
        blockedElements.set(id, "unsafe_navigation_target");
      }
    }
  }
  for (const target of result.targets.completed) {
    const destination = target.duplicateOfStateId ?? target.stateId;
    if (!destination) continue;
    for (const id of target.sourceObservationIds) linkTargets.set(id, destination);
  }

  const snapshotsById = new Map(snapshots.map((snapshot) => [snapshot.stateId, snapshot]));

  const stateRef = (snapshot: StateSnapshot): string => {
    const existing = stateAliases.get(snapshot.stateId);
    if (existing) return existing;
    const alias = `s${++counters.s}`;
    stateAliases.set(snapshot.stateId, alias);
    aliases.set(alias, {
      alias,
      kind: "state",
      evidenceIds: [snapshot.pageCaptureObservationId],
      stateId: snapshot.stateId,
      label: snapshot.title,
      texts: [snapshot.title, ...snapshot.headings.map((h) => h.text)],
      authenticationWall: snapshot.authenticationWall
    });
    return alias;
  };

  const elementRef = (id: string, stateId: string, label: string, elementType: string, texts: string[] = []): string => {
    const existing = byEvidence.get(id);
    if (existing) return existing;
    const alias = `e${++counters.e}`;
    byEvidence.set(id, alias);
    const entry: AliasEntry = { alias, kind: "element", evidenceIds: [id], stateId, label, elementType, texts: [label, ...texts] };
    if (executedElements.has(id)) entry.executed = true;
    if (blockedElements.has(id)) entry.blocked = true;
    aliases.set(alias, entry);
    return alias;
  };

  // Order: navigation states first (exploration order), interaction states after their parent.
  const ordered: StateSnapshot[] = [];
  const children = new Map<string, StateSnapshot[]>();
  for (const state of result.states) {
    const snapshot = snapshotsById.get(state.stateId);
    if (!snapshot) continue;
    if (state.parentStateId && snapshotsById.has(state.parentStateId)) {
      children.set(state.parentStateId, [...(children.get(state.parentStateId) ?? []), snapshot]);
    }
  }
  const visit = (snapshot: StateSnapshot) => {
    ordered.push(snapshot);
    for (const child of children.get(snapshot.stateId) ?? []) visit(child);
  };
  const parentOf = new Map(result.states.map((s) => [s.stateId, s.parentStateId]));
  for (const state of result.states) {
    const snapshot = snapshotsById.get(state.stateId);
    if (snapshot && !(state.parentStateId && snapshotsById.has(state.parentStateId))) visit(snapshot);
  }
  for (const snapshot of ordered) stateRef(snapshot);

  /* Navigation groups: listed once per distinct structure. */
  const navigation: CompiledContext["navigation"] = [];
  const navSignatures = new Set<string>();
  const navLabels = new Set<string>();
  const navigationDestinations = new Set<string>();
  // Destinations are learned from every occurrence of a menu, not only the first one listed
  // (a menu item rarely links its own page, which is not a navigation target).
  const destinationByLabel = new Map<string, string>();
  for (const snapshot of ordered) {
    for (const group of snapshot.navigation) {
      for (const item of group.items) {
        const destination = linkTargets.get(item.id);
        if (!destination) continue;
        navigationDestinations.add(destination);
        const key = `${norm(group.name)}|${norm(item.label)}`;
        if (!destinationByLabel.has(key)) destinationByLabel.set(key, destination);
      }
    }
  }
  for (const snapshot of ordered) {
    for (const group of snapshot.navigation) {
      const items = group.items
        .map((item) => ({ item, label: cleaner.clean(item.label, 60) }))
        .filter((entry) => entry.label);
      const signature = `${norm(group.name)}|${items.map((entry) => norm(entry.label)).sort().join(",")}`;
      if (navSignatures.has(signature)) {
        duplicatesRemoved += 1;
        continue;
      }
      navSignatures.add(signature);
      const groupRef = elementRef(group.id, snapshot.stateId, group.name, "navigation", items.map((entry) => entry.label));
      navigation.push({
        ref: groupRef,
        name: cleaner.clean(group.name, 60),
        items: items.map(({ item, label }) => {
          navLabels.add(norm(label));
          const destination = linkTargets.get(item.id) ?? destinationByLabel.get(`${norm(group.name)}|${norm(item.label)}`);
          const to = destination ? stateAliases.get(destination) : undefined;
          return { ref: elementRef(item.id, snapshot.stateId, label, "link"), label, ...(to ? { to } : {}) };
        })
      });
    }
  }

  /* Site-wide controls: labels present on most navigation states. */
  const navigationStates = ordered.filter((s) => s.trigger === "navigation");
  const occurrences = new Map<string, number>();
  for (const snapshot of navigationStates) {
    const seen = new Set<string>();
    for (const item of [...snapshot.buttons, ...snapshot.links]) seen.add(norm(item.label));
    for (const key of seen) occurrences.set(key, (occurrences.get(key) ?? 0) + 1);
  }
  const globalThreshold = Math.max(2, Math.ceil(navigationStates.length * 0.6));
  const globalKeys = new Set([...occurrences].filter(([key, count]) => key && count >= globalThreshold).map(([key]) => key));
  const headingCounts = new Map<string, number>();
  for (const snapshot of navigationStates) {
    for (const key of new Set(snapshot.headings.map((h) => norm(h.text)))) headingCounts.set(key, (headingCounts.get(key) ?? 0) + 1);
  }
  const sharedHeadingKeys = new Set(
    navigationStates.length >= 2 ? [...headingCounts].filter(([key, count]) => key && count >= globalThreshold).map(([key]) => key) : []
  );
  const sharedHeadings: string[] = [];
  const globalControls: CompiledContext["globalControls"] = [];
  const globalSeen = new Set<string>();

  /* States. */
  const restricted: CompiledContext["restricted"] = [];
  const restrictedSeen = new Set<string>();
  const proseSeen = new Set<string>();
  const states: CompiledState[] = [];
  const textPerState = options.textPerState ?? 400;

  for (const snapshot of ordered) {
    const ref = stateAliases.get(snapshot.stateId)!;
    const parentId = parentOf.get(snapshot.stateId) ?? null;
    const parent = parentId ? snapshotsById.get(parentId) : undefined;
    const inParent = (kind: string, label: string) =>
      !!parent && parentKeys(parent).has(`${kind}:${norm(label)}`);
    const viaInteraction = result.interactions.find((i) => i.resultStateId === snapshot.stateId && i.decision === "executed");

    const compiled: CompiledState = {
      ref,
      path: safePath(snapshot.url),
      title: cleaner.clean(snapshot.title, 100),
      trigger: snapshot.trigger,
      ...(parent ? { parent: stateAliases.get(parent.stateId)! } : {}),
      ...(viaInteraction ? { via: cleaner.clean(viaInteraction.elementLabel, 60) } : {}),
      ...(snapshot.authenticationWall ? { authWall: true as const } : {}),
      headings: [],
      actions: [],
      links: [],
      fields: [],
      forms: [],
      tables: [],
      tabs: [],
      dialogs: [],
      text: ""
    };

    const skipText = new Set<string>([norm(snapshot.title)]);
    for (const heading of snapshot.headings) {
      const text = cleaner.clean(heading.text, 100);
      if (!text) continue;
      skipText.add(norm(text));
      if (sharedHeadingKeys.has(norm(text))) {
        if (!sharedHeadings.includes(text)) sharedHeadings.push(text);
        else duplicatesRemoved += 1;
        continue;
      }
      if (inParent("heading", text)) continue;
      if (!compiled.headings.includes(text)) compiled.headings.push(text);
    }

    for (const button of snapshot.buttons) {
      const label = cleaner.clean(button.label, 60);
      if (!label) continue;
      skipText.add(norm(label));
      const key = norm(label);
      const blockedReason = blockedElements.get(button.id);
      if (globalKeys.has(key) && snapshot.trigger === "navigation") {
        if (!globalSeen.has(key)) {
          globalSeen.add(key);
          globalControls.push({ ref: elementRef(button.id, snapshot.stateId, label, "button"), label, kind: button.kind });
        } else duplicatesRemoved += 1;
        continue;
      }
      if (inParent("button", label)) {
        duplicatesRemoved += 1;
        continue;
      }
      const itemRef = elementRef(button.id, snapshot.stateId, label, "button");
      compiled.actions.push({ ref: itemRef, label, kind: button.kind, ...(button.disabled ? { disabled: true as const } : {}) });
      if (blockedReason === "risky_label" && !restrictedSeen.has(key)) {
        restrictedSeen.add(key);
        restricted.push({ ref: itemRef, label, reason: "not exercised: potentially state-changing" });
      }
    }

    const rowGroups = new Map<string, number>();
    for (const link of snapshot.links) {
      const label = cleaner.clean(link.label, 60);
      if (!label) continue;
      const key = norm(label);
      skipText.add(key);
      if (navLabels.has(key)) {
        duplicatesRemoved += 1;
        continue;
      }
      if (globalKeys.has(key) && snapshot.trigger === "navigation") {
        if (!globalSeen.has(key)) {
          globalSeen.add(key);
          globalControls.push({ ref: elementRef(link.id, snapshot.stateId, label, "link"), label, kind: "link" });
        } else duplicatesRemoved += 1;
        continue;
      }
      if (inParent("link", label)) {
        duplicatesRemoved += 1;
        continue;
      }
      if (link.internal === false) continue; // external links carry little product meaning
      const path = safePath(link.url);
      if (path.includes(":id")) {
        const count = (rowGroups.get(path) ?? 0) + 1;
        rowGroups.set(path, count);
        if (count > 1) {
          repeatedRowsCollapsed += 1;
          continue;
        }
      }
      const destination = linkTargets.get(link.id);
      const to = destination ? stateAliases.get(destination) : undefined;
      const itemRef = elementRef(link.id, snapshot.stateId, label, "link");
      compiled.links.push({ ref: itemRef, label, ...(to ? { to } : {}) });
      if (blockedElements.get(link.id) === "unsafe_navigation_target" && !restrictedSeen.has(key)) {
        restrictedSeen.add(key);
        restricted.push({ ref: itemRef, label, reason: "not followed: potentially state-changing link" });
      }
    }
    // Annotate the first row of each collapsed group.
    for (const [path, count] of rowGroups) {
      if (count < 2) continue;
      const first = compiled.links.find((link) => {
        const entry = aliases.get(link.ref);
        const source = snapshot.links.find((l) => l.id === entry?.evidenceIds[0]);
        return source && safePath(source.url) === path;
      });
      if (first) first.label = `${first.label} (+${count - 1} similar)`;
    }

    const formRefs = new Map<string, string>();
    for (const form of snapshot.forms) {
      const name = cleaner.clean(form.name, 80) || "form";
      if (inParent("form", name)) {
        duplicatesRemoved += 1;
        continue;
      }
      const fieldLabels = snapshot.fields.filter((f) => f.formId === form.id).map((f) => cleaner.clean(f.label, 60)).filter(Boolean);
      const itemRef = elementRef(form.id, snapshot.stateId, name, "form", fieldLabels);
      formRefs.set(form.id, itemRef);
      compiled.forms.push({ ref: itemRef, label: name, method: form.method });
    }
    for (const field of snapshot.fields) {
      const label = cleaner.clean(field.label, 60);
      if (!label) continue;
      skipText.add(norm(label));
      if (inParent("field", label)) {
        duplicatesRemoved += 1;
        continue;
      }
      const options = field.options?.map((option) => cleaner.clean(option, 40)).filter(Boolean).slice(0, 6);
      const form = field.formId ? formRefs.get(field.formId) : undefined;
      compiled.fields.push({
        ref: elementRef(field.id, snapshot.stateId, label, "field", options ?? []),
        label,
        type: field.type,
        ...(field.required ? { required: true as const } : {}),
        ...(field.sensitive ? { sensitive: true as const } : {}),
        ...(form ? { form } : {}),
        ...(options && options.length > 0 ? { options } : {})
      });
    }
    for (const table of snapshot.tables) {
      const name = cleaner.clean(table.name, 80) || "table";
      const columns = table.columns.map((column) => cleaner.clean(column, 40)).filter(Boolean);
      if (inParent("table", `${name}${columns.join()}`)) {
        duplicatesRemoved += 1;
        continue;
      }
      for (const column of columns) skipText.add(norm(column));
      compiled.tables.push({ ref: elementRef(table.id, snapshot.stateId, name, "table", columns), label: name, columns, rows: table.rowCount });
    }
    for (const tab of snapshot.tabs) {
      const label = cleaner.clean(tab.label, 60);
      if (!label) continue;
      skipText.add(norm(label));
      if (inParent("tab", label)) {
        duplicatesRemoved += 1;
        continue;
      }
      compiled.tabs.push({ ref: elementRef(tab.id, snapshot.stateId, label, "tab"), label, ...(tab.selected ? { selected: true as const } : {}) });
    }
    for (const dialog of snapshot.dialogs) {
      const name = cleaner.clean(dialog.name, 80);
      if (name) compiled.dialogs.push({ ref: elementRef(dialog.id, snapshot.stateId, name, "dialog"), label: name });
    }
    for (const label of navLabels) skipText.add(label);
    const prose = cleaner.cleanProse(snapshot.prose.join(" | "), textPerState, new Set([...skipText, ...proseSeen]));
    for (const sentence of prose.split(/(?<=[.!?])\s+/)) proseSeen.add(norm(sentence));
    compiled.text = prose;
    states.push(compiled);
  }

  /* Executed transitions (navigation and interactions). */
  const transitions: CompiledContext["transitions"] = [];
  const transitionSeen = new Set<string>();
  const addTransition = (fromId: string, toId: string, kind: string, label: string, evidenceIds: string[]) => {
    const from = stateAliases.get(fromId);
    const to = stateAliases.get(toId);
    if (!from || !to || from === to || evidenceIds.length === 0) return;
    // Transitions into repeated record pages (same path pattern) are listed once per source.
    const destinationPath = safePath(snapshotsById.get(toId)?.url);
    const key = destinationPath.includes(":id") ? `${from}>${destinationPath}:${kind}` : `${from}>${to}:${kind}`;
    if (transitionSeen.has(key)) return;
    transitionSeen.add(key);
    const alias = `t${++counters.t}`;
    const clean = cleaner.clean(label, 60);
    aliases.set(alias, {
      alias,
      kind: "transition",
      evidenceIds,
      stateId: fromId,
      label: clean,
      texts: [clean],
      executed: true,
      fromStateId: fromId,
      toStateId: toId
    });
    transitions.push({ ref: alias, from, to, kind, label: clean });
  };
  for (const interaction of result.interactions) {
    if (interaction.decision !== "executed" || !interaction.resultStateId || !interaction.stateChanged) continue;
    addTransition(interaction.stateId, interaction.resultStateId, interaction.action ?? "interaction", interaction.elementLabel, [
      interaction.interactionId,
      interaction.elementObservationId
    ]);
  }
  for (const edge of result.graph.edges) {
    if (edge.type !== "NAVIGATES_TO" || edge.properties.navigationExecuted !== true) continue;
    const destination = pageState.get(edge.target);
    if (!destination) continue;
    const labels = Array.isArray(edge.properties.labels) ? edge.properties.labels : [];
    // Navigation into a state already reachable from the navigation menu is implied by it.
    if (navigationDestinations.has(destination)) continue;
    addTransition(edge.source, destination, "navigation", String(labels[0] ?? ""), edge.evidence);
  }

  const startUrl = safeParse(result.session.startUrl);
  const description = ordered.map((snapshot) => cleaner.clean(snapshot.description, 300)).find(Boolean) ?? "";
  const context: CompiledContext = {
    application: {
      origin: startUrl ? startUrl.host : "",
      entryPath: safePath(result.session.startUrl),
      titles: [...new Set(states.map((s) => s.title).filter(Boolean))].slice(0, 5),
      ...(description ? { description } : {}),
      ...(sharedHeadings.length > 0 ? { sharedHeadings } : {})
    },
    navigation,
    globalControls,
    states,
    transitions,
    restricted
  };

  /* Token budget: degrade detail first, then drop the lowest-priority states. */
  let truncated = false;
  let statesOmitted = 0;
  const size = () => estimateTokens(JSON.stringify(context));
  if (size() > options.tokenBudget) {
    truncated = true;
    for (const state of context.states) state.text = state.text.slice(0, 120);
  }
  if (size() > options.tokenBudget) {
    for (const state of context.states) state.text = "";
  }
  if (size() > options.tokenBudget) {
    for (const state of context.states) state.links = state.links.filter((link) => link.to);
  }
  if (size() > options.tokenBudget) {
    context.transitions = context.transitions.slice(0, 40);
  }
  while (size() > options.tokenBudget && context.states.length > 1) {
    // Interaction states and the deepest pages go first (they were explored last).
    const index = findLastIndex(context.states, (s) => s.trigger === "interaction");
    context.states.splice(index >= 0 ? index : context.states.length - 1, 1);
    statesOmitted += 1;
  }
  const kept = new Set(context.states.map((s) => s.ref));
  context.transitions = context.transitions.filter((t) => kept.has(t.from) && kept.has(t.to));

  const compiledJson = JSON.stringify(context);
  const originalJson = JSON.stringify(result);
  const originalBytes = Buffer.byteLength(originalJson) + Buffer.byteLength(JSON.stringify(snapshots));
  const compiledBytes = Buffer.byteLength(compiledJson);
  return {
    context,
    aliases,
    stateAliases,
    metrics: {
      originalBytes,
      compiledBytes,
      compressionRatio: Math.round((originalBytes / Math.max(1, compiledBytes)) * 10) / 10,
      originalEstimatedTokens: Math.ceil(originalBytes / 3.5),
      compiledEstimatedTokens: estimateTokens(compiledJson),
      tokenBudget: options.tokenBudget,
      statesTotal: ordered.length,
      statesIncluded: context.states.length,
      statesOmitted,
      duplicatesRemoved,
      repeatedRowsCollapsed,
      personalDataRedactions: cleaner.personalData,
      injectionFiltered: cleaner.injections,
      truncated
    }
  };
}

const parentKeyCache = new WeakMap<StateSnapshot, Set<string>>();

function parentKeys(snapshot: StateSnapshot): Set<string> {
  const cached = parentKeyCache.get(snapshot);
  if (cached) return cached;
  const keys = new Set<string>([
    ...snapshot.headings.map((h) => `heading:${norm(h.text)}`),
    ...snapshot.buttons.map((b) => `button:${norm(b.label)}`),
    ...snapshot.links.map((l) => `link:${norm(l.label)}`),
    ...snapshot.fields.map((f) => `field:${norm(f.label)}`),
    ...snapshot.forms.map((f) => `form:${norm(f.name || "form")}`),
    ...snapshot.tables.map((t) => `table:${norm(`${t.name || "table"}${t.columns.join()}`)}`),
    ...snapshot.tabs.map((t) => `tab:${norm(t.label)}`)
  ]);
  parentKeyCache.set(snapshot, keys);
  return keys;
}

function findLastIndex<T>(items: T[], predicate: (item: T) => boolean): number {
  for (let index = items.length - 1; index >= 0; index -= 1) if (predicate(items[index]!)) return index;
  return -1;
}

function safeParse(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

import { randomUUID } from "node:crypto";
import type { RawElement, RawExtraction } from "../discovery.schemas.js";
import type {
  ButtonObservation,
  DialogObservation,
  EvidenceRecord,
  FormObservation,
  HeadingObservation,
  InputObservation,
  LinkObservation,
  MenuItemObservation,
  NavigationMenuObservation,
  ObservationBase,
  SelectObservation,
  TabListObservation,
  TabObservation,
  TableObservation
} from "../discovery.types.js";
import {
  discoverNavigation,
  type NavigationDiscoveryResult,
  type NavigationLimits
} from "../navigation/navigation-discovery.js";
import { buildLocatorCandidates, buildSemanticIndex } from "./locators.js";
import type { Sanitizer } from "./sanitize.js";

/**
 * Maps a validated raw extraction into evidence-backed observations. Every
 * observation originates from one element seen in the rendered page; nothing
 * is inferred or synthesised.
 */

export interface ObservationContext {
  sourceUrl: string;
  observedAt: string;
  sanitizer: Sanitizer;
  isInternal: (url: URL) => boolean;
  navigationLimits: NavigationLimits;
}

export interface ObservationSet {
  headings: HeadingObservation[];
  tables: TableObservation[];
  dialogs: DialogObservation[];
  menus: NavigationMenuObservation[];
  links: LinkObservation[];
  buttons: ButtonObservation[];
  inputs: InputObservation[];
  selects: SelectObservation[];
  tabLists: TabListObservation[];
  tabs: TabObservation[];
  menuItems: MenuItemObservation[];
  forms: FormObservation[];
  navigation: NavigationDiscoveryResult;
  evidence: EvidenceRecord[];
  ariaRoles: Record<string, number>;
  visibleInteractiveCount: number;
  visiblePasswordFields: number;
}

const VALID_ROLE = /^[a-z]{2,30}$/;
const SENSITIVE_AUTOCOMPLETE = /(?:password|one-time-code|cc-|csc)/i;
const SENSITIVE_NAME = /(?:pass(?:word|wd)?|pwd|secret|token|otp|cvv|cvc|ssn|\bpin\b)/i;

function isSensitiveField(element: RawElement): boolean {
  if ((element.inputType ?? "").toLowerCase() === "password") return true;
  if (SENSITIVE_AUTOCOMPLETE.test(element.autocomplete ?? "")) return true;
  return SENSITIVE_NAME.test(`${element.nameAttribute ?? ""} ${element.name}`);
}

function safeUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export function buildObservations(raw: RawExtraction, context: ObservationContext): ObservationSet {
  const { sanitizer, sourceUrl, observedAt } = context;
  const idByRef = new Map<number, string>();
  for (const element of raw.elements) idByRef.set(element.ref, `obs_${randomUUID()}`);
  const ref = (value: number | null): string | null => (value === null ? null : idByRef.get(value) ?? null);

  const semanticIndex = buildSemanticIndex(raw.elements);

  const base = (element: RawElement): ObservationBase => ({
    observationId: idByRef.get(element.ref)!,
    elementType: element.kind,
    sourceUrl,
    observedAt,
    accessibleName: sanitizer.text(element.name, 200),
    accessibleNameSource: element.nameSource.replace(/[^a-z-]/gi, "").slice(0, 40),
    role: element.role && VALID_ROLE.test(element.role) ? element.role : null,
    tagName: element.tag.replace(/[^a-z0-9-]/gi, "").slice(0, 60),
    visible: element.visible,
    disabled: element.disabled,
    inShadowDom: element.inShadowDom,
    locatorCandidates: buildLocatorCandidates(element, semanticIndex, sanitizer)
  });

  const set: Omit<ObservationSet, "navigation" | "evidence" | "ariaRoles" | "visibleInteractiveCount" | "visiblePasswordFields"> = {
    headings: [],
    tables: [],
    dialogs: [],
    menus: [],
    links: [],
    buttons: [],
    inputs: [],
    selects: [],
    tabLists: [],
    tabs: [],
    menuItems: [],
    forms: []
  };

  // Navigation first, so links can reference their navigation target.
  const navigation = discoverNavigation({
    anchors: raw.anchors.map((anchor) => ({
      observationId: ref(anchor.ref),
      href: anchor.href,
      label: anchor.name,
      visible: anchor.visible,
      inNavigation: anchor.inNavigation,
      download: anchor.download
    })),
    pageUrl: sourceUrl,
    isInternal: context.isInternal,
    sanitizer,
    observedAt,
    limits: context.navigationLimits
  });

  const formElements: RawElement[] = [];
  const tabListElements: RawElement[] = [];
  const menuElements: RawElement[] = [];
  const containerMembers = new Map<number, RawElement[]>();
  const formMembers = new Map<number, RawElement[]>();
  let visibleInteractiveCount = 0;
  let visiblePasswordFields = 0;

  for (const element of raw.elements) {
    if (element.containerRef !== null) {
      const members = containerMembers.get(element.containerRef) ?? [];
      members.push(element);
      containerMembers.set(element.containerRef, members);
    }
    if (element.formRef !== null) {
      const members = formMembers.get(element.formRef) ?? [];
      members.push(element);
      formMembers.set(element.formRef, members);
    }
    if (element.visible && ["link", "button", "input", "select", "tab", "menuitem"].includes(element.kind)) {
      visibleInteractiveCount += 1;
    }

    switch (element.kind) {
      case "heading":
        if (element.visible) set.headings.push({ ...base(element), level: element.level ?? 2 });
        break;
      case "table":
        set.tables.push({
          ...base(element),
          columns: (element.columns ?? []).map((column) => sanitizer.text(column, 120)),
          rowCount: element.rowCount ?? 0
        });
        break;
      case "dialog":
        set.dialogs.push({ ...base(element), open: element.open ?? false, modal: element.modal ?? false });
        break;
      case "link": {
        const observation = base(element);
        set.links.push({
          ...observation,
          href: sanitizer.url(element.href ?? null),
          isInternal: navigation.internalByObservation.get(observation.observationId) ?? null,
          navigationTargetId: navigation.targetIdByObservation.get(observation.observationId) ?? null,
          opensNewWindow: element.opensNewWindow ?? false,
          download: element.download ?? false,
          containerObservationId: ref(element.containerRef)
        });
        break;
      }
      case "button":
        set.buttons.push({
          ...base(element),
          formObservationId: ref(element.formRef),
          containerObservationId: ref(element.containerRef),
          buttonType: sanitizer.nullableText(element.buttonType, 40),
          expanded: element.tag === "summary" ? element.detailsOpen ?? false : element.expanded ?? null,
          hasPopup: sanitizer.nullableText(element.hasPopup, 20),
          controls: sanitizer.nullableText(element.controls, 120)
        });
        break;
      case "input": {
        const sensitive = isSensitiveField(element);
        if (sensitive && element.visible && (element.inputType ?? "") === "password") visiblePasswordFields += 1;
        set.inputs.push({
          ...base(element),
          inputType: sanitizer.text(element.inputType ?? "text", 40),
          nameAttribute: sanitizer.nullableText(element.nameAttribute, 120),
          placeholder: sanitizer.nullableText(element.placeholder, 120),
          required: element.required ?? false,
          readOnly: element.readOnly ?? false,
          autocomplete: sanitizer.nullableText(element.autocomplete, 60),
          sensitive,
          formObservationId: ref(element.formRef)
        });
        break;
      }
      case "select":
        set.selects.push({
          ...base(element),
          nameAttribute: sanitizer.nullableText(element.nameAttribute, 120),
          options: (element.options ?? []).map((option) => ({
            label: sanitizer.text(option.label, 120),
            disabled: option.disabled
          })),
          optionCount: element.optionCount ?? 0,
          multiple: element.multiple ?? false,
          required: element.required ?? false,
          formObservationId: ref(element.formRef)
        });
        break;
      case "tab":
        set.tabs.push({
          ...base(element),
          selected: element.selected ?? false,
          controls: sanitizer.nullableText(element.controls, 120),
          tabListObservationId: ref(element.containerRef),
          formObservationId: ref(element.formRef)
        });
        break;
      case "menuitem":
        set.menuItems.push({
          ...base(element),
          menuObservationId: ref(element.containerRef),
          formObservationId: ref(element.formRef),
          expanded: element.expanded ?? null,
          hasPopup: sanitizer.nullableText(element.hasPopup, 20),
          controls: sanitizer.nullableText(element.controls, 120)
        });
        break;
      case "tablist":
        tabListElements.push(element);
        break;
      case "navigation":
      case "menu":
        menuElements.push(element);
        break;
      case "form":
        formElements.push(element);
        break;
    }
  }

  const observationOf = (element: RawElement) => idByRef.get(element.ref)!;

  for (const element of tabListElements) {
    set.tabLists.push({
      ...base(element),
      orientation: element.orientation ?? "horizontal",
      tabObservationIds: (containerMembers.get(element.ref) ?? []).filter((m) => m.kind === "tab").map(observationOf)
    });
  }

  for (const element of menuElements) {
    const items = (containerMembers.get(element.ref) ?? [])
      .filter((member) => member.kind === "link" || member.kind === "menuitem" || member.kind === "button")
      .map((member) => ({
        observationId: observationOf(member),
        label: sanitizer.text(member.name, 120),
        href: member.kind === "link" ? sanitizer.url(member.href ?? null) : null
      }));
    set.menus.push({ ...base(element), items });
  }

  for (const element of formElements) {
    const members = formMembers.get(element.ref) ?? [];
    const fields = members.filter((m) => m.kind === "input" || m.kind === "select");
    const action = element.action ? sanitizer.url(element.action) : null;
    const actionUrl = action ? safeUrl(action) : null;
    set.forms.push({
      ...base(element),
      method: element.method ?? "get",
      action,
      actionIsInternal: actionUrl ? context.isInternal(actionUrl) : null,
      fieldObservationIds: fields.map(observationOf),
      submitButtonObservationIds: members.filter((m) => m.kind === "button").map(observationOf),
      containsSensitiveFields: fields.some(isSensitiveField)
    });
  }

  const allObservations: ObservationBase[] = [
    ...set.headings,
    ...set.menus,
    ...set.links,
    ...set.buttons,
    ...set.forms,
    ...set.inputs,
    ...set.selects,
    ...set.tabLists,
    ...set.tabs,
    ...set.menuItems,
    ...set.tables,
    ...set.dialogs
  ];
  const evidence: EvidenceRecord[] = allObservations.map((observation) => ({
    observationId: observation.observationId,
    elementType: observation.elementType,
    accessibleName: observation.accessibleName,
    sourceUrl: observation.sourceUrl,
    observedAt: observation.observedAt
  }));

  const ariaRoles = Object.fromEntries(
    Object.entries(raw.roleCounts)
      .filter(([role]) => VALID_ROLE.test(role))
      .sort(([, a], [, b]) => b - a)
  );

  return { ...set, navigation, evidence, ariaRoles, visibleInteractiveCount, visiblePasswordFields };
}

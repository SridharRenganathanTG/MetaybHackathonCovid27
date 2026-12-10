/**
 * Public response types for the discovery API (Phase 1).
 *
 * Every observed element carries its own evidence fields (observation ID,
 * source URL, element type, accessible name, locator candidates, timestamp).
 * Cross-references between elements use observation IDs.
 */

export type ElementType =
  | "link"
  | "button"
  | "input"
  | "select"
  | "tab"
  | "tablist"
  | "dialog"
  | "table"
  | "heading"
  | "navigation"
  | "menu"
  | "menuitem"
  | "form";

export type LocatorStrategy = "testId" | "role" | "label" | "placeholder" | "text" | "css" | "cssPath";

export interface LocatorCandidate {
  strategy: LocatorStrategy;
  /** Human-readable value: the test id, accessible name, label, text or selector. */
  value: string;
  role?: string;
  selector?: string;
  /** Equivalent Playwright locator expression (for display; never evaluated by the API). */
  playwright: string;
  stability: "high" | "medium" | "low";
  /**
   * Whether the candidate matched exactly one element. For CSS strategies this
   * is measured in the document (or shadow root); for role/label/placeholder/
   * text it is measured across the extracted visible elements. null = unknown.
   */
  unique: boolean | null;
}

export interface ObservationBase {
  observationId: string;
  elementType: ElementType;
  sourceUrl: string;
  observedAt: string;
  accessibleName: string;
  accessibleNameSource: string;
  role: string | null;
  tagName: string;
  visible: boolean;
  disabled: boolean;
  inShadowDom: boolean;
  locatorCandidates: LocatorCandidate[];
}

export interface HeadingObservation extends ObservationBase {
  level: number;
}

export interface LinkObservation extends ObservationBase {
  href: string | null;
  isInternal: boolean | null;
  navigationTargetId: string | null;
  opensNewWindow: boolean;
  download: boolean;
  containerObservationId: string | null;
}

export interface ButtonObservation extends ObservationBase {
  formObservationId: string | null;
  containerObservationId: string | null;
  /** HTML button type ("submit", "button", "reset", ...) for native buttons, else null. */
  buttonType: string | null;
  /** aria-expanded state (or <details> open state for <summary>); null when not expandable. */
  expanded: boolean | null;
  hasPopup: string | null;
  controls: string | null;
}

export interface InputObservation extends ObservationBase {
  inputType: string;
  nameAttribute: string | null;
  placeholder: string | null;
  required: boolean;
  readOnly: boolean;
  autocomplete: string | null;
  /** Credential, one-time-code or payment field. Values are never read for any field. */
  sensitive: boolean;
  formObservationId: string | null;
}

export interface SelectObservation extends ObservationBase {
  nameAttribute: string | null;
  options: Array<{ label: string; disabled: boolean }>;
  optionCount: number;
  multiple: boolean;
  required: boolean;
  formObservationId: string | null;
}

export interface TabObservation extends ObservationBase {
  selected: boolean;
  controls: string | null;
  tabListObservationId: string | null;
  formObservationId: string | null;
}

export interface TabListObservation extends ObservationBase {
  orientation: "horizontal" | "vertical";
  tabObservationIds: string[];
}

export interface MenuItemObservation extends ObservationBase {
  menuObservationId: string | null;
  formObservationId: string | null;
  expanded: boolean | null;
  hasPopup: string | null;
  controls: string | null;
}

export interface TableObservation extends ObservationBase {
  columns: string[];
  rowCount: number;
}

export interface DialogObservation extends ObservationBase {
  open: boolean;
  modal: boolean;
}

export interface FormObservation extends ObservationBase {
  method: "get" | "post" | "dialog";
  action: string | null;
  actionIsInternal: boolean | null;
  fieldObservationIds: string[];
  submitButtonObservationIds: string[];
  containsSensitiveFields: boolean;
}

export interface NavigationMenuObservation extends ObservationBase {
  items: Array<{ observationId: string; label: string; href: string | null }>;
}

export interface NavigationTarget {
  targetId: string;
  url: string;
  labels: string[];
  occurrences: number;
  sourceObservationIds: string[];
  inNavigationMenu: boolean;
  visible: boolean;
  /** Heuristic: logout/delete-style link that a future explorer must not follow. */
  potentiallyStateChanging: boolean;
  likelyDownload: boolean;
  sourceUrl: string;
  discoveredAt: string;
}

export interface ExternalLink {
  url: string;
  host: string;
  labels: string[];
  occurrences: number;
  sourceObservationIds: string[];
}

export type WarningCode =
  | "AUTHENTICATION_REQUIRED"
  | "NON_SUCCESS_STATUS"
  | "EXTRACTION_LIMIT_REACHED"
  | "REQUESTS_BLOCKED"
  | "NAVIGATION_BLOCKED"
  | "POPUP_BLOCKED"
  | "DIALOG_DISMISSED"
  | "IFRAMES_NOT_EXPLORED"
  | "PAGE_NOT_STABLE"
  | "NO_NAVIGATION_TARGETS"
  | "CONTENT_REDACTED"
  | "MUTATION_REQUESTS_BLOCKED"
  | "BUDGET_CLAMPED"
  | "GRAPH_TRUNCATED"
  | "NAVIGATION_FAILED";

export interface DiscoveryWarning {
  code: WarningCode;
  message: string;
  details?: Record<string, string | number | boolean | string[]>;
}

export interface PageCaptureEvidence {
  observationId: string;
  type: "page_capture";
  requestedUrl: string;
  url: string;
  httpStatus: number | null;
  redirectChain: string[];
  capturedAt: string;
  browser: { name: "chromium"; version: string };
  viewport: { width: number; height: number };
  domNodesScanned: number;
  domScanTruncated: boolean;
  shadowRootsScanned: number;
  /** SHA-256 of the validated raw extraction, for later integrity comparison. */
  contentDigest: string;
}

export interface EvidenceRecord {
  observationId: string;
  elementType: ElementType;
  accessibleName: string;
  sourceUrl: string;
  observedAt: string;
}

export interface DiscoveryResult {
  sessionId: string;
  status: "completed" | "partial";
  productUrl: string;
  page: {
    requestedUrl: string;
    finalUrl: string;
    title: string;
    metaDescription: string;
    language: string;
    httpStatus: number | null;
    redirectChain: string[];
    headings: HeadingObservation[];
    tables: TableObservation[];
    dialogs: DialogObservation[];
    ariaRoles: Record<string, number>;
  };
  navigation: {
    menus: NavigationMenuObservation[];
    targets: NavigationTarget[];
    externalLinks: ExternalLink[];
  };
  interactiveElements: {
    links: LinkObservation[];
    buttons: ButtonObservation[];
    inputs: InputObservation[];
    selects: SelectObservation[];
    tabLists: TabListObservation[];
    tabs: TabObservation[];
    menuItems: MenuItemObservation[];
  };
  forms: FormObservation[];
  evidence: {
    pageCapture: PageCaptureEvidence;
    observations: EvidenceRecord[];
  };
  warnings: DiscoveryWarning[];
  startedAt: string;
  completedAt: string;
  durationMs: number;
}

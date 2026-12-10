import { z } from "zod";
import { MAX_URL_LENGTH } from "./security/network-policy.js";

/** POST /api/v1/discovery request body. Unknown properties are rejected. */
export const discoveryRequestSchema = z
  .object({
    url: z
      .string({ error: "url must be a string" })
      .trim()
      .min(1, "url is required")
      .max(MAX_URL_LENGTH, `url must be at most ${MAX_URL_LENGTH} characters`)
  })
  .strict();

export type DiscoveryRequest = z.infer<typeof discoveryRequestSchema>;

/*
 * Schema for the object returned by the in-page extraction script. The page
 * is untrusted, so the result is validated for shape and bounded in size
 * before any of it is used.
 */

const boundedString = (max: number) => z.string().max(max);
const optionalString = (max: number) => z.string().max(max).nullable().optional();

export const RAW_ELEMENT_KINDS = [
  "link",
  "button",
  "input",
  "select",
  "tab",
  "tablist",
  "dialog",
  "table",
  "heading",
  "navigation",
  "menu",
  "menuitem",
  "form"
] as const;

const rawLocatorSchema = z.object({
  strategy: z.enum(["testId", "role", "label", "placeholder", "text", "css", "cssPath"]),
  value: boundedString(2000),
  role: optionalString(60),
  selector: optionalString(2000),
  count: z.number().int().optional()
});

const rawElementSchema = z.object({
  ref: z.number().int().nonnegative(),
  kind: z.enum(RAW_ELEMENT_KINDS),
  tag: boundedString(100),
  role: z.string().max(100).nullable(),
  name: boundedString(2000),
  nameSource: boundedString(40),
  visible: z.boolean(),
  disabled: z.boolean(),
  inShadowDom: z.boolean(),
  testId: z.object({ attribute: boundedString(40), value: boundedString(200) }).nullable(),
  placeholder: optionalString(200),
  nameAttribute: optionalString(200),
  locators: z.array(rawLocatorSchema).max(20),
  formRef: z.number().int().nullable(),
  containerRef: z.number().int().nullable(),
  href: optionalString(8192),
  opensNewWindow: z.boolean().optional(),
  download: z.boolean().optional(),
  level: z.number().int().min(1).max(6).optional(),
  inputType: optionalString(60),
  required: z.boolean().optional(),
  readOnly: z.boolean().optional(),
  autocomplete: optionalString(100),
  options: z.array(z.object({ label: boundedString(200), disabled: z.boolean() })).max(500).optional(),
  optionCount: z.number().int().nonnegative().optional(),
  multiple: z.boolean().optional(),
  selected: z.boolean().optional(),
  controls: optionalString(200),
  orientation: z.enum(["horizontal", "vertical"]).optional(),
  open: z.boolean().optional(),
  modal: z.boolean().optional(),
  columns: z.array(boundedString(2000)).max(200).optional(),
  rowCount: z.number().int().nonnegative().optional(),
  expanded: z.boolean().nullable().optional(),
  hasPopup: optionalString(20),
  detailsOpen: z.boolean().optional(),
  buttonType: optionalString(40),
  method: z.enum(["get", "post", "dialog"]).optional(),
  action: optionalString(8192)
});

const rawAnchorSchema = z.object({
  ref: z.number().int().nullable(),
  href: z.string().max(8192).nullable(),
  name: boundedString(2000),
  visible: z.boolean(),
  inNavigation: z.boolean(),
  download: z.boolean()
});

export const rawExtractionSchema = z.object({
  url: z.string().max(8192),
  title: boundedString(1000),
  metaDescription: boundedString(2000),
  language: boundedString(100),
  visibleTextLength: z.number().int().nonnegative(),
  textSample: z.string().max(5000).default(""),
  proseSample: z.array(z.string().max(500)).max(400).default([]),
  elements: z.array(rawElementSchema).max(5000),
  anchors: z.array(rawAnchorSchema).max(5000),
  roleCounts: z.record(z.string().max(100), z.number().int().nonnegative()),
  truncatedKinds: z.array(z.string().max(40)).max(50),
  challengeMarkers: z.array(z.string().max(40)).max(20),
  stats: z.object({
    nodesScanned: z.number().int().nonnegative(),
    scanTruncated: z.boolean(),
    shadowRoots: z.number().int().nonnegative(),
    iframes: z.number().int().nonnegative(),
    hiddenInputsOmitted: z.number().int().nonnegative(),
    hiddenElementsSkipped: z.number().int().nonnegative(),
    anchorsTruncated: z.boolean()
  })
});

export type RawExtraction = z.infer<typeof rawExtractionSchema>;
export type RawElement = z.infer<typeof rawElementSchema>;
export type RawAnchor = z.infer<typeof rawAnchorSchema>;
export type RawLocator = z.infer<typeof rawLocatorSchema>;

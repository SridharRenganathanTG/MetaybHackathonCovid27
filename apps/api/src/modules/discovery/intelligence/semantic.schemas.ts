import { z } from "zod";

/**
 * Schemas for (1) the untrusted JSON returned by the model and (2) the
 * validated semantic output returned by the API.
 *
 * Model output schemas are tolerant in shape (unknown keys are stripped,
 * over-long strings and lists are cut, unknown enum values fall back to a
 * neutral value) but strict in type: anything else fails parsing and is
 * treated as an invalid response. References are plain strings here; whether
 * they exist is decided afterwards by the deterministic evidence validator.
 */

export const ACTION_TYPES = [
  "view",
  "search",
  "navigate",
  "create",
  "update",
  "delete",
  "configure",
  "export",
  "import",
  "authenticate",
  "communicate",
  "transact",
  "approve",
  "other"
] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

export const RISK_LEVELS = ["low", "medium", "high", "critical"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const CAPABILITY_STATUSES = ["observed", "inferred", "verified", "restricted", "unknown"] as const;
export type CapabilityStatus = (typeof CAPABILITY_STATUSES)[number];

export const RELATIONSHIP_TYPES = ["CONTAINS", "OPERATES_ON", "NAVIGATES_TO", "PRECEDES", "RELATED_TO", "PART_OF"] as const;
export type RelationshipType = (typeof RELATIONSHIP_TYPES)[number];

const text = (max: number) =>
  z.preprocess((value) => (value === null || value === undefined ? "" : value), z.string()).transform((value) => value.trim().slice(0, max));

const optionalText = (max: number) =>
  z
    .preprocess((value) => (value === undefined ? null : value), z.string().nullable())
    .transform((value) => (value === null ? null : value.trim().slice(0, max) || null));

const refs = (max: number) =>
  z
    .preprocess((value) => (value === undefined || value === null ? [] : value), z.array(z.string()))
    .transform((values) => [...new Set(values.map((v) => v.trim()).filter(Boolean))].slice(0, max));

const strings = (max: number, length: number) =>
  z
    .preprocess((value) => (value === undefined || value === null ? [] : value), z.array(z.string()))
    .transform((values) => values.map((v) => v.trim().slice(0, length)).filter(Boolean).slice(0, max));

const oneOf = <T extends readonly string[]>(values: T, fallback: T[number]) =>
  z
    .preprocess((value) => (typeof value === "string" ? value.trim().toLowerCase() : value), z.string().optional())
    .transform((value) => ((values as readonly string[]).includes(value ?? "") ? (value as T[number]) : fallback));

const list = <T extends z.ZodTypeAny>(item: T, max: number) =>
  z
    .preprocess((value) => (value === undefined || value === null ? [] : value), z.array(item))
    .transform((values) => values.slice(0, max));

/* Stage A: page-group analysis ------------------------------------------ */

export const stageACapabilitySchema = z.object({
  key: text(20),
  name: text(100),
  description: text(400),
  businessPurpose: text(300),
  action: oneOf(ACTION_TYPES, "other"),
  risk: oneOf(RISK_LEVELS, "medium"),
  status: oneOf(CAPABILITY_STATUSES, "unknown"),
  states: refs(20),
  elements: refs(30),
  evidence: refs(40),
  uncertainties: strings(5, 200)
});

export const stageAEntitySchema = z.object({
  name: text(80),
  attributes: strings(25, 60),
  capabilities: refs(20),
  evidence: refs(30)
});

export const stageAOutputSchema = z.object({
  states: list(z.object({ ref: text(20), purpose: text(240) }), 60),
  capabilities: list(stageACapabilitySchema, 25),
  entities: list(stageAEntitySchema, 15)
});
export type StageAOutput = z.infer<typeof stageAOutputSchema>;

/* Stages B + D: modules, product profile, merges, relationships ---------- */

export const synthesisOutputSchema = z.object({
  product: z
    .object({
      name: optionalText(80),
      category: text(80),
      businessPurpose: text(400),
      audience: strings(8, 80),
      evidence: refs(30),
      uncertainties: strings(5, 200)
    })
    .nullable()
    .optional()
    .transform((value) => value ?? null),
  modules: list(
    z.object({
      key: text(20),
      name: text(80),
      description: text(300),
      capabilities: refs(60),
      states: refs(40),
      evidence: refs(40)
    }),
    20
  ),
  duplicates: list(z.object({ keep: text(20), merge: refs(10) }), 40),
  entityDuplicates: list(z.object({ keep: text(20), merge: refs(10) }), 30),
  relationships: list(
    z.object({
      source: text(20),
      target: text(20),
      type: z
        .preprocess((value) => (typeof value === "string" ? value.trim().toUpperCase() : value), z.string().optional())
        .transform((value) => ((RELATIONSHIP_TYPES as readonly string[]).includes(value ?? "") ? (value as RelationshipType) : "RELATED_TO")),
      evidence: refs(20)
    }),
    80
  ),
  uncertainties: strings(10, 200)
});
export type SynthesisOutput = z.infer<typeof synthesisOutputSchema>;

/** JSON.parse + schema; throws on any violation (treated as an invalid AI response). */
export function parseModelJson<T>(schema: z.ZodType<T>, content: string): T {
  const trimmed = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const value: unknown = JSON.parse(trimmed);
  return schema.parse(value);
}

/* Validated API output ----------------------------------------------------- */

export interface ProductProfile {
  name: string | null;
  category: string;
  businessPurpose: string;
  audience: string[];
  evidenceIds: string[];
  uncertainties: string[];
}

export interface BusinessModule {
  moduleId: string;
  name: string;
  description: string;
  stateIds: string[];
  capabilityIds: string[];
  evidenceIds: string[];
}

export interface CapabilityVerification {
  method: "navigation_executed" | "interaction_executed";
  evidenceIds: string[];
  /** What the verification establishes (and what it does not). */
  note: string;
}

export interface BusinessCapability {
  capabilityId: string;
  moduleId: string | null;
  name: string;
  description: string;
  businessPurpose: string;
  action: ActionType;
  risk: RiskLevel;
  status: CapabilityStatus;
  verification: CapabilityVerification | null;
  stateIds: string[];
  elementIds: string[];
  evidenceIds: string[];
  /** Share of the capability name's content words found in its cited evidence (0..1). */
  lexicalSupport: number;
  uncertainties: string[];
}

export interface BusinessEntity {
  entityId: string;
  name: string;
  /** Only attributes that appear in the cited evidence (column names, field labels, headings). */
  attributes: string[];
  capabilityIds: string[];
  evidenceIds: string[];
}

export interface CandidateRelationship {
  relationshipId: string;
  sourceId: string;
  targetId: string;
  type: RelationshipType;
  basis: "observed" | "inferred";
  evidenceIds: string[];
}

export interface UnresolvedItem {
  kind: "capability" | "entity" | "module" | "relationship" | "product";
  name: string;
  reason: string;
}

export interface EvidenceReference {
  evidenceId: string;
  kind: "page_capture" | "element" | "interaction";
  label: string;
  stateId: string | null;
  elementType?: string;
}

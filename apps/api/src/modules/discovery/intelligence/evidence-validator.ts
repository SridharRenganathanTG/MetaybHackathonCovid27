import { mentionsRiskyAction } from "../exploration/safety-policy.js";
import { shortHash } from "../exploration/state-fingerprint.js";
import type { AliasEntry, CompilationResult } from "./context-compiler.js";
import { looksLikeInjection } from "./context-compiler.js";
import {
  RISK_LEVELS,
  type ActionType,
  type BusinessCapability,
  type BusinessEntity,
  type BusinessModule,
  type CandidateRelationship,
  type CapabilityStatus,
  type CapabilityVerification,
  type ProductProfile,
  type RiskLevel,
  type StageAOutput,
  type SynthesisOutput,
  type UnresolvedItem
} from "./semantic.schemas.js";

/**
 * Deterministic validation of everything the model returns.
 *
 * The model can only propose. This validator decides, using the server-owned
 * session only:
 *  - references are resolved through the alias table; unknown ones are dropped
 *  - a claim without any valid evidence is rejected (listed as unresolved)
 *  - "verified" is never taken from the model; it is assigned only from
 *    deterministic execution evidence (a rendered state / executed navigation
 *    or interaction) for read-only capabilities that are lexically grounded
 *  - "restricted" requires a policy-blocked element or an authentication wall
 *  - "observed" requires direct UI evidence whose text supports the claim;
 *    otherwise the capability is "inferred" and the gap is recorded
 *  - risk has a deterministic floor per action type
 *  - entity attributes are kept only when they appear in the cited evidence
 *  - duplicates are consolidated; relationships must connect existing items
 * Passing validation means "grounded in observed evidence", not "proven
 * correct": uncertainties are preserved and reported.
 */

export interface CandidateCapability {
  key: string;
  name: string;
  description: string;
  businessPurpose: string;
  action: ActionType;
  proposedRisk: RiskLevel;
  proposedStatus: CapabilityStatus;
  aliases: Set<string>;
  uncertainties: string[];
  entityNames: Set<string>;
}

export interface CandidateEntity {
  key: string;
  name: string;
  attributes: string[];
  aliases: Set<string>;
  capabilityKeys: Set<string>;
}

export interface ValidationStats {
  invalidReferences: number;
  claimsRejected: number;
  verifiedClaimsIgnored: number;
  statusDowngrades: number;
  attributesDropped: number;
  duplicatesMerged: number;
  relationshipsRejected: number;
  injectionLikeOutput: number;
}

const READ_ONLY_ACTIONS: ReadonlySet<ActionType> = new Set(["view", "navigate"]);

const RISK_FLOOR: Record<ActionType, RiskLevel> = {
  view: "low",
  search: "low",
  navigate: "low",
  export: "low",
  create: "medium",
  update: "medium",
  configure: "medium",
  import: "medium",
  communicate: "medium",
  authenticate: "medium",
  approve: "medium",
  delete: "high",
  transact: "high",
  other: "low"
};

const STOP_WORDS = new Set(
  "a an the and or of to for in on with by from at as is are be its it this that via into your their our all any each new existing view views viewing manage managing management access accessing open opening see browse browsing page pages section sections list lists listing details detail info information data item items record records user users application app system feature features perform performing use using ability capability work working handle handling".split(
    " "
  )
);

function stem(token: string): string {
  if (token.length > 5 && token.endsWith("ies")) return `${token.slice(0, -3)}y`;
  if (token.length > 5 && token.endsWith("ing")) return token.slice(0, -3);
  if (token.length > 4 && token.endsWith("ed")) return token.slice(0, -2);
  if (token.length > 4 && token.endsWith("es") && !token.endsWith("ses")) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) return token.slice(0, -1);
  return token;
}

export function contentStems(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token))
    .map(stem);
}

function stemsMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 4 && long.startsWith(short);
}

/** Share of the claim's content words that appear in the evidence texts (1 when the claim has none). */
export function lexicalSupport(claim: string, evidenceTexts: readonly string[]): number {
  const claimStems = [...new Set(contentStems(claim))];
  if (claimStems.length === 0) return 1;
  const evidenceStems = new Set(evidenceTexts.flatMap((t) => contentStems(t)));
  const matched = claimStems.filter((s) => [...evidenceStems].some((e) => stemsMatch(s, e))).length;
  return Math.round((matched / claimStems.length) * 100) / 100;
}

function dedupeKey(name: string, action: string): string {
  return `${action}|${[...new Set(contentStems(name))].sort().join(" ")}`;
}

function maxRisk(a: RiskLevel, b: RiskLevel): RiskLevel {
  return RISK_LEVELS.indexOf(a) >= RISK_LEVELS.indexOf(b) ? a : b;
}

function cleanOutput(value: string, stats: ValidationStats): string {
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2028\u2029\u2066-\u2069\ufeff]/g, " ").replace(/\s+/g, " ").trim();
  if (looksLikeInjection(text)) {
    stats.injectionLikeOutput += 1;
    return "";
  }
  return text;
}

export class EvidenceValidator {
  readonly stats: ValidationStats = {
    invalidReferences: 0,
    claimsRejected: 0,
    verifiedClaimsIgnored: 0,
    statusDowngrades: 0,
    attributesDropped: 0,
    duplicatesMerged: 0,
    relationshipsRejected: 0,
    injectionLikeOutput: 0
  };
  readonly unresolved: UnresolvedItem[] = [];
  private readonly aliases: Map<string, AliasEntry>;
  private readonly stateTexts = new Map<string, string[]>();
  private capabilityCounter = 0;
  private entityCounter = 0;

  constructor(private readonly compilation: CompilationResult) {
    this.aliases = compilation.aliases;
    for (const entry of this.aliases.values()) {
      if (!entry.stateId) continue;
      const texts = this.stateTexts.get(entry.stateId) ?? [];
      texts.push(...entry.texts);
      this.stateTexts.set(entry.stateId, texts);
    }
  }

  /** Resolves alias references, counting and dropping unknown ones. */
  resolve(refs: readonly string[], kinds?: ReadonlyArray<AliasEntry["kind"]>): AliasEntry[] {
    const resolved: AliasEntry[] = [];
    for (const ref of refs) {
      const entry = this.aliases.get(ref);
      if (!entry || (kinds && !kinds.includes(entry.kind))) {
        this.stats.invalidReferences += 1;
        continue;
      }
      resolved.push(entry);
    }
    return resolved;
  }

  /* Stage A ------------------------------------------------------------- */

  acceptStageA(output: StageAOutput): { capabilities: CandidateCapability[]; entities: CandidateEntity[]; purposes: Map<string, string> } {
    const purposes = new Map<string, string>();
    for (const state of output.states) {
      const entry = this.aliases.get(state.ref);
      const purpose = cleanOutput(state.purpose, this.stats);
      if (entry?.kind === "state" && purpose) purposes.set(state.ref, purpose);
    }

    const localKeys = new Map<string, string>();
    const capabilities: CandidateCapability[] = [];
    for (const raw of output.capabilities) {
      const name = cleanOutput(raw.name, this.stats);
      if (!name) {
        this.reject("capability", raw.name || "(unnamed)", "missing or unsafe name");
        continue;
      }
      const resolved = [
        ...this.resolve(raw.states, ["state"]),
        ...this.resolve(raw.elements, ["element"]),
        ...this.resolve(raw.evidence)
      ];
      if (resolved.length === 0) {
        this.reject("capability", name, "no valid evidence reference");
        continue;
      }
      const key = `C${++this.capabilityCounter}`;
      if (raw.key) localKeys.set(raw.key, key);
      const uncertainties = raw.uncertainties.map((u) => cleanOutput(u, this.stats)).filter(Boolean);
      if (raw.status === "verified") {
        this.stats.verifiedClaimsIgnored += 1;
        uncertainties.push("The model asserted verification; verification is assigned only from execution evidence.");
      }
      capabilities.push({
        key,
        name,
        description: cleanOutput(raw.description, this.stats),
        businessPurpose: cleanOutput(raw.businessPurpose, this.stats),
        action: raw.action,
        proposedRisk: raw.risk,
        proposedStatus: raw.status === "verified" ? "observed" : raw.status,
        aliases: new Set(resolved.map((entry) => entry.alias)),
        uncertainties,
        entityNames: new Set()
      });
    }

    const entities: CandidateEntity[] = [];
    for (const raw of output.entities) {
      const name = cleanOutput(raw.name, this.stats);
      if (!name) continue;
      const resolved = this.resolve(raw.evidence);
      if (resolved.length === 0) {
        this.reject("entity", name, "no valid evidence reference");
        continue;
      }
      const texts = resolved.flatMap((entry) => [...entry.texts, ...(entry.stateId ? this.stateTexts.get(entry.stateId) ?? [] : [])]);
      const attributes = raw.attributes.filter((attribute) => lexicalSupport(attribute, texts) === 1);
      this.stats.attributesDropped += raw.attributes.length - attributes.length;
      const capabilityKeys = new Set<string>();
      for (const ref of raw.capabilities) {
        const mapped = localKeys.get(ref);
        if (mapped) capabilityKeys.add(mapped);
        else this.stats.invalidReferences += 1;
      }
      const entity: CandidateEntity = {
        key: `N${++this.entityCounter}`,
        name,
        attributes: [...new Set(attributes)],
        aliases: new Set(resolved.map((entry) => entry.alias)),
        capabilityKeys
      };
      for (const capability of capabilities) if (capabilityKeys.has(capability.key)) capability.entityNames.add(name);
      entities.push(entity);
    }
    return { capabilities, entities, purposes };
  }

  /* Stage C: deterministic consolidation ------------------------------------ */

  consolidateCapabilities(candidates: CandidateCapability[]): { capabilities: CandidateCapability[]; renamed: Map<string, string> } {
    const renamed = new Map<string, string>();
    const byKey = new Map<string, CandidateCapability>();
    const byElements = new Map<string, CandidateCapability>();
    const result: CandidateCapability[] = [];
    for (const candidate of candidates) {
      const nameKey = dedupeKey(candidate.name, candidate.action);
      const elementKey = `${candidate.action}|${[...candidate.aliases].filter((a) => a.startsWith("e")).sort().join(",")}`;
      const existing = byKey.get(nameKey) ?? (elementKey.endsWith("|") ? undefined : byElements.get(elementKey));
      if (existing) {
        this.mergeInto(existing, candidate);
        renamed.set(candidate.key, existing.key);
        continue;
      }
      byKey.set(nameKey, candidate);
      if (!elementKey.endsWith("|")) byElements.set(elementKey, candidate);
      result.push(candidate);
    }
    return { capabilities: result, renamed };
  }

  mergeInto(target: CandidateCapability, duplicate: CandidateCapability): void {
    for (const alias of duplicate.aliases) target.aliases.add(alias);
    for (const name of duplicate.entityNames) target.entityNames.add(name);
    if (duplicate.description.length > target.description.length) target.description = duplicate.description;
    if (!target.businessPurpose) target.businessPurpose = duplicate.businessPurpose;
    target.proposedRisk = maxRisk(target.proposedRisk, duplicate.proposedRisk);
    for (const uncertainty of duplicate.uncertainties) if (!target.uncertainties.includes(uncertainty)) target.uncertainties.push(uncertainty);
    this.stats.duplicatesMerged += 1;
  }

  consolidateEntities(candidates: CandidateEntity[], capabilityRenames: Map<string, string>): { entities: CandidateEntity[]; renamed: Map<string, string> } {
    const renamed = new Map<string, string>();
    const byName = new Map<string, CandidateEntity>();
    const result: CandidateEntity[] = [];
    for (const candidate of candidates) {
      candidate.capabilityKeys = new Set([...candidate.capabilityKeys].map((key) => capabilityRenames.get(key) ?? key));
      const key = [...new Set(contentStems(candidate.name))].sort().join(" ") || candidate.name.toLowerCase();
      const existing = byName.get(key);
      if (existing) {
        this.mergeEntity(existing, candidate);
        renamed.set(candidate.key, existing.key);
        continue;
      }
      byName.set(key, candidate);
      result.push(candidate);
    }
    return { entities: result, renamed };
  }

  mergeEntity(target: CandidateEntity, duplicate: CandidateEntity): void {
    for (const alias of duplicate.aliases) target.aliases.add(alias);
    for (const key of duplicate.capabilityKeys) target.capabilityKeys.add(key);
    target.attributes = [...new Set([...target.attributes, ...duplicate.attributes])].slice(0, 40);
    this.stats.duplicatesMerged += 1;
  }

  /* Final capability / entity ------------------------------------------------ */

  finaliseCapability(candidate: CandidateCapability, moduleId: string | null): BusinessCapability {
    const entries = [...candidate.aliases].map((alias) => this.aliases.get(alias)!).filter(Boolean);
    const elements = entries.filter((e) => e.kind === "element");
    const transitions = entries.filter((e) => e.kind === "transition");
    const stateIds = new Set<string>();
    for (const entry of entries) {
      if (entry.kind === "state" && entry.stateId) stateIds.add(entry.stateId);
      if (entry.kind === "element" && entry.stateId) stateIds.add(entry.stateId);
      if (entry.kind === "transition" && entry.toStateId) stateIds.add(entry.toStateId);
    }
    const evidenceIds = new Set<string>(entries.flatMap((e) => e.evidenceIds));
    const texts = entries.flatMap((e) => e.texts);
    const stateWideTexts = [...stateIds].flatMap((id) => this.stateTexts.get(id) ?? []);
    const support = lexicalSupport(candidate.name, elements.length > 0 ? [...texts, ...stateWideTexts] : [...texts, ...stateWideTexts]);
    const uncertainties = [...candidate.uncertainties];
    if (support === 0) uncertainties.push("The capability name is not supported by the text of its cited evidence.");

    // Status: deterministic.
    let status: CapabilityStatus = candidate.proposedStatus === "unknown" ? "unknown" : "inferred";
    let verification: CapabilityVerification | null = null;
    const statesRendered = entries.filter((e) => e.kind === "state" && !e.authenticationWall);
    const executedElements = elements.filter((e) => e.executed);
    const blocked = elements.filter((e) => e.blocked);
    const authWalled = entries.some((e) => e.authenticationWall);

    if (READ_ONLY_ACTIONS.has(candidate.action) && support > 0 && (executedElements.length > 0 || transitions.length > 0 || statesRendered.length > 0)) {
      status = "verified";
      const interactionEvidence = transitions.length > 0 || executedElements.some((e) => e.elementType !== "link");
      verification = {
        method: interactionEvidence ? "interaction_executed" : "navigation_executed",
        evidenceIds: [
          ...new Set([...transitions, ...executedElements, ...statesRendered].flatMap((e) => e.evidenceIds))
        ].slice(0, 10),
        note: "The explorer rendered or exercised the cited UI during discovery. This confirms the entry point exists and responds; it does not prove the business interpretation."
      };
    } else if ((blocked.length > 0 && blocked.length === elements.length) || (authWalled && !READ_ONLY_ACTIONS.has(candidate.action))) {
      status = "restricted";
      uncertainties.push(
        authWalled
          ? "The capability is behind an authentication wall and could not be explored."
          : "The safety policy did not exercise this capability (potentially state-changing)."
      );
    } else if (candidate.proposedStatus === "observed" || candidate.proposedStatus === "restricted") {
      if (elements.length > 0 && support > 0) status = "observed";
      else this.stats.statusDowngrades += 1;
    }
    if (candidate.proposedStatus === "restricted" && status !== "restricted") {
      uncertainties.push("The model suggested the capability is restricted, but no blocking evidence was observed.");
    }

    let risk = maxRisk(candidate.proposedRisk, RISK_FLOOR[candidate.action]);
    if (mentionsRiskyAction(candidate.name) && risk === "low" && !READ_ONLY_ACTIONS.has(candidate.action)) risk = "medium";

    return {
      capabilityId: `cap_${shortHash(dedupeKey(candidate.name, candidate.action))}`,
      moduleId,
      name: candidate.name,
      description: candidate.description,
      businessPurpose: candidate.businessPurpose,
      action: candidate.action,
      risk,
      status,
      verification,
      stateIds: [...stateIds],
      elementIds: [...new Set(elements.flatMap((e) => e.evidenceIds))],
      evidenceIds: [...evidenceIds],
      lexicalSupport: support,
      uncertainties: [...new Set(uncertainties)].slice(0, 8)
    };
  }

  finaliseEntity(candidate: CandidateEntity, capabilityIds: Map<string, string>): BusinessEntity {
    const evidenceIds = [...new Set([...candidate.aliases].flatMap((alias) => this.aliases.get(alias)?.evidenceIds ?? []))];
    return {
      entityId: `ent_${shortHash([...new Set(contentStems(candidate.name))].sort().join(" ") || candidate.name)}`,
      name: candidate.name,
      attributes: candidate.attributes,
      capabilityIds: [...new Set([...candidate.capabilityKeys].map((key) => capabilityIds.get(key)).filter((id): id is string => !!id))],
      evidenceIds
    };
  }

  /* Stages B + D --------------------------------------------------------------- */

  acceptProduct(raw: SynthesisOutput["product"], titles: string[]): ProductProfile | null {
    if (!raw) return null;
    const resolved = this.resolve(raw.evidence);
    if (resolved.length === 0) {
      this.reject("product", raw.name ?? "product profile", "no valid evidence reference");
      return null;
    }
    const texts = [...titles, ...resolved.flatMap((entry) => entry.texts)];
    const uncertainties = raw.uncertainties.map((u) => cleanOutput(u, this.stats)).filter(Boolean);
    let name = raw.name ? cleanOutput(raw.name, this.stats) : null;
    if (name && lexicalSupport(name, texts) < 1) {
      uncertainties.push(`The proposed product name "${name}" does not appear in the observed titles or headings.`);
      name = null;
    }
    return {
      name,
      category: cleanOutput(raw.category, this.stats),
      businessPurpose: cleanOutput(raw.businessPurpose, this.stats),
      audience: raw.audience.map((a) => cleanOutput(a, this.stats)).filter(Boolean),
      evidenceIds: [...new Set(resolved.flatMap((entry) => entry.evidenceIds))],
      uncertainties: [...uncertainties, "The product profile is an interpretation of the observed interface."]
    };
  }

  acceptModules(
    raw: SynthesisOutput["modules"],
    capabilityKeys: Set<string>
  ): Array<{ module: Omit<BusinessModule, "capabilityIds">; capabilityKeys: string[] }> {
    const modules: Array<{ module: Omit<BusinessModule, "capabilityIds">; capabilityKeys: string[] }> = [];
    const assigned = new Set<string>();
    const names = new Set<string>();
    for (const entry of raw) {
      const name = cleanOutput(entry.name, this.stats);
      if (!name || names.has(name.toLowerCase())) continue;
      const keys: string[] = [];
      for (const key of entry.capabilities) {
        if (!capabilityKeys.has(key)) {
          this.stats.invalidReferences += 1;
          continue;
        }
        if (assigned.has(key)) continue;
        assigned.add(key);
        keys.push(key);
      }
      const states = this.resolve(entry.states, ["state"]);
      const evidence = this.resolve(entry.evidence);
      if (keys.length === 0 && states.length === 0) {
        this.reject("module", name, "no existing capability or state");
        continue;
      }
      names.add(name.toLowerCase());
      modules.push({
        module: {
          moduleId: `mod_${shortHash(name.toLowerCase())}`,
          name,
          description: cleanOutput(entry.description, this.stats),
          stateIds: [...new Set(states.map((s) => s.stateId!))],
          evidenceIds: [...new Set([...states, ...evidence].flatMap((e) => e.evidenceIds))]
        },
        capabilityKeys: keys
      });
    }
    return modules;
  }

  acceptRelationship(
    raw: SynthesisOutput["relationships"][number],
    ids: Map<string, { id: string; evidenceIds: Set<string>; elementIds: Set<string> }>
  ): CandidateRelationship | null {
    const source = ids.get(raw.source);
    const target = ids.get(raw.target);
    if (!source || !target || source.id === target.id) {
      this.stats.relationshipsRejected += 1;
      this.unresolved.push({ kind: "relationship", name: `${raw.source} ${raw.type} ${raw.target}`, reason: "references a nonexistent item" });
      return null;
    }
    const cited = this.resolve(raw.evidence);
    const evidenceIds = new Set([...cited.flatMap((e) => e.evidenceIds)]);
    const sharedElements = [...source.elementIds].filter((id) => target.elementIds.has(id));
    const transition = cited.some((e) => e.kind === "transition");
    const basis: CandidateRelationship["basis"] = sharedElements.length > 0 || (raw.type === "NAVIGATES_TO" && transition) ? "observed" : "inferred";
    for (const id of sharedElements) evidenceIds.add(id);
    if (evidenceIds.size === 0) {
      // Fall back to the evidence of both endpoints: the relationship itself is an inference.
      for (const id of [...source.evidenceIds].slice(0, 3)) evidenceIds.add(id);
      for (const id of [...target.evidenceIds].slice(0, 3)) evidenceIds.add(id);
    }
    return relationship(source.id, target.id, raw.type, basis, [...evidenceIds]);
  }

  reject(kind: UnresolvedItem["kind"], name: string, reason: string): void {
    this.stats.claimsRejected += 1;
    if (this.unresolved.length < 50) this.unresolved.push({ kind, name: name.slice(0, 100), reason });
  }
}

export function relationship(
  sourceId: string,
  targetId: string,
  type: CandidateRelationship["type"],
  basis: CandidateRelationship["basis"],
  evidenceIds: string[]
): CandidateRelationship {
  return {
    relationshipId: `rel_${shortHash(`${type}|${sourceId}|${targetId}`)}`,
    sourceId,
    targetId,
    type,
    basis,
    evidenceIds: [...new Set(evidenceIds)].slice(0, 12)
  };
}

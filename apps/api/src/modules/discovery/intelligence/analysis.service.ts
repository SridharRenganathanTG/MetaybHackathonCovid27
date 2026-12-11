import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { DiscoveryError } from "../discovery.errors.js";
import { AiProviderError, type AiErrorKind } from "./ai/ai-provider.js";
import { AiClient, AnalysisBudget, UsageTracker, estimateTokens, type UsageReport } from "./ai/ai-client.js";
import { compileContext, type CompilationResult, type CompiledContext, type CompiledState, type ContextMetrics } from "./context-compiler.js";
import { EvidenceValidator, relationship, type CandidateCapability, type CandidateEntity, type ValidationStats } from "./evidence-validator.js";
import type { IntelligenceConfig } from "./intelligence.config.js";
import { PROMPT_VERSION, STAGE_A_SYSTEM, SYNTHESIS_SYSTEM, observationBlock } from "./prompts.js";
import {
  parseModelJson,
  stageAOutputSchema,
  synthesisOutputSchema,
  type BusinessCapability,
  type BusinessEntity,
  type BusinessModule,
  type CandidateRelationship,
  type EvidenceReference,
  type ProductProfile,
  type StageAOutput,
  type SynthesisOutput,
  type UnresolvedItem
} from "./semantic.schemas.js";
import type { SessionStore, StoredSession } from "./session-store.js";

/**
 * Semantic analysis pipeline (Phase 3), bounded and hierarchical:
 *   Stage A    - page-group batches: capabilities, entities, state purposes
 *   Stage C    - deterministic consolidation of duplicate capabilities/entities
 *   Stage B+D  - one synthesis request: modules, product profile, model-proposed
 *                merges and relationships
 * Requests are batched (never one per UI element), capped per analysis and per
 * session, and every response passes schema and evidence validation. When the
 * provider fails nothing is fabricated: failed batches are reported and the
 * result is partial, or the request fails if no batch succeeded.
 */

export type AnalysisStatus = "completed" | "partial";

export type AnalysisWarningCode =
  | "AI_BATCH_FAILED"
  | "AI_SYNTHESIS_FAILED"
  | "AI_SYNTHESIS_SKIPPED"
  | "AI_RATE_LIMITED"
  | "CONTEXT_TRUNCATED"
  | "ANALYSIS_COVERAGE_LIMITED"
  | "PROMPT_INJECTION_FILTERED"
  | "PERSONAL_DATA_REDACTED"
  | "INVALID_AI_REFERENCES"
  | "AI_CLAIMS_REJECTED"
  | "AI_VERIFIED_STATUS_IGNORED"
  | "NO_CAPABILITIES_VALIDATED"
  | "EXPLORATION_INCOMPLETE";

export interface AnalysisWarning {
  code: AnalysisWarningCode;
  message: string;
  details?: Record<string, string | number | boolean | string[]>;
}

export interface AnalysisStageReport {
  stage: "A" | "B+D";
  batch: number;
  stateIds: string[];
  status: "succeeded" | "failed" | "skipped";
  error?: AiErrorKind;
}

export interface AnalysisResult {
  analysisId: string;
  sessionId: string;
  status: AnalysisStatus;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  product: ProductProfile | null;
  modules: BusinessModule[];
  capabilities: BusinessCapability[];
  entities: BusinessEntity[];
  relationships: CandidateRelationship[];
  unresolved: UnresolvedItem[];
  uncertainties: string[];
  evidence: { references: EvidenceReference[] };
  warnings: AnalysisWarning[];
  context: ContextMetrics & { batches: number; promptVersion: string };
  usage: UsageReport & { budget: { maxRequests: number; maxTotalTokens: number; sessionRequestsUsed: number; sessionRequestLimit: number } };
  validation: ValidationStats;
  stages: AnalysisStageReport[];
}

export interface AnalysisOptions {
  maxRequests?: number;
}

export class AnalysisService {
  constructor(
    private readonly deps: {
      config: IntelligenceConfig;
      store: SessionStore;
      client: AiClient | null;
      unavailableReason: string | null;
    }
  ) {}

  get configured(): boolean {
    return this.deps.client !== null;
  }

  async analyze(sessionId: string, owner: string, options: AnalysisOptions = {}, signal?: AbortSignal): Promise<AnalysisResult> {
    const session = this.deps.store.get(sessionId, owner);
    if (!session) throw new DiscoveryError("SESSION_NOT_FOUND");
    const client = this.deps.client;
    if (!client) {
      throw new DiscoveryError("AI_NOT_CONFIGURED", { details: { reason: this.deps.unavailableReason ?? "No AI provider configured." } });
    }
    const config = this.deps.config;
    const sessionRemaining = config.maxRequestsPerSession - session.aiRequestsUsed;
    if (sessionRemaining <= 0) {
      throw new DiscoveryError("AI_BUDGET_EXHAUSTED", { details: { sessionRequestLimit: config.maxRequestsPerSession } });
    }

    const analysisId = randomUUID();
    const startedAt = new Date();
    const startedPerf = performance.now();
    const maxRequests = Math.min(options.maxRequests ?? config.maxRequestsPerAnalysis, config.maxRequestsPerAnalysis, sessionRemaining);
    const budget = new AnalysisBudget(maxRequests, config.maxTotalTokensPerAnalysis, Date.now() + config.analysisTimeoutMs);
    const usage = new UsageTracker(client.provider.name, client.provider.model);

    const run = new AnalysisRun(session, client, config, budget, usage, signal);
    try {
      if (client.provider.verifyModel) {
        try {
          await client.provider.verifyModel(signal);
        } catch (error) {
          throw providerFailure(error, analysisId, usage.report);
        }
      }
      const outcome = await run.execute(analysisId);
      const durationMs = Math.round(performance.now() - startedPerf);
      const result: AnalysisResult = {
        ...outcome,
        analysisId,
        sessionId,
        startedAt: startedAt.toISOString(),
        completedAt: new Date().toISOString(),
        durationMs,
        usage: {
          ...usage.report,
          budget: {
            maxRequests,
            maxTotalTokens: config.maxTotalTokensPerAnalysis,
            sessionRequestsUsed: session.aiRequestsUsed + usage.report.requests,
            sessionRequestLimit: config.maxRequestsPerSession
          }
        }
      };
      this.deps.store.recordAnalysis(session, result);
      return result;
    } catch (error) {
      if (error instanceof DiscoveryError) {
        error.sessionId = sessionId;
        error.durationMs = Math.round(performance.now() - startedPerf);
      }
      throw error;
    } finally {
      session.aiRequestsUsed += usage.report.requests;
    }
  }
}

function providerFailure(error: unknown, analysisId: string, usage: UsageReport, kinds?: AiErrorKind[]): DiscoveryError {
  const aiError = error instanceof AiProviderError ? error : null;
  const kind = aiError?.kind ?? kinds?.[0] ?? "unavailable";
  const details = {
    analysisId,
    reason: kind,
    requests: usage.requests,
    ...(kinds ? { batchFailures: kinds } : {})
  };
  if (kind === "budget_exhausted") return new DiscoveryError("AI_BUDGET_EXHAUSTED", { details, cause: error });
  const retryAfterSeconds = aiError?.retryAfterMs ? Math.max(1, Math.ceil(aiError.retryAfterMs / 1000)) : kind === "rate_limited" ? 30 : undefined;
  return new DiscoveryError("AI_PROVIDER_UNAVAILABLE", {
    details,
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    cause: error
  });
}

type RunOutcome = Omit<AnalysisResult, "analysisId" | "sessionId" | "startedAt" | "completedAt" | "durationMs" | "usage">;

class AnalysisRun {
  private readonly warnings: AnalysisWarning[] = [];
  private readonly stages: AnalysisStageReport[] = [];
  private compilation!: CompilationResult;
  private validator!: EvidenceValidator;

  constructor(
    private readonly session: StoredSession,
    private readonly client: AiClient,
    private readonly config: IntelligenceConfig,
    private readonly budget: AnalysisBudget,
    private readonly usage: UsageTracker,
    private readonly signal: AbortSignal | undefined
  ) {}

  async execute(analysisId: string): Promise<RunOutcome> {
    this.compilation = compileContext(this.session.result, this.session.snapshots, { tokenBudget: this.config.contextTokenBudget });
    this.validator = new EvidenceValidator(this.compilation);
    const { context, metrics } = this.compilation;
    this.contextWarnings(metrics);

    /* Stage A */
    const reserve = Math.min(this.config.maxRetries, 2) + 1; // synthesis + some retry headroom
    const maxBatches = Math.max(1, this.budget.maxRequests - reserve);
    const { batches, omittedStates } = planBatches(context, this.config.maxInputTokensPerRequest, maxBatches);
    if (omittedStates > 0) {
      this.warnings.push({
        code: "ANALYSIS_COVERAGE_LIMITED",
        message: "Not every state fitted into the AI request budget; some states were not analysed.",
        details: { omittedStates }
      });
    }

    const results = await Promise.allSettled(
      batches.map((batch) =>
        this.client.generate(
          {
            purpose: "stage_a",
            system: STAGE_A_SYSTEM,
            user: observationBlock(`Prompt ${PROMPT_VERSION}. Analyse these application states.`, batchPayload(context, batch)),
            maxOutputTokens: this.config.maxOutputTokensPerRequest,
            parse: (content) => parseModelJson(stageAOutputSchema, content)
          },
          this.callContext()
        )
      )
    );

    const candidates: CandidateCapability[] = [];
    const entityCandidates: CandidateEntity[] = [];
    const purposes = new Map<string, string>();
    const failures: AiErrorKind[] = [];
    results.forEach((settled, index) => {
      const stateIds = batches[index]!.map((s) => this.realStateId(s.ref));
      if (settled.status === "fulfilled") {
        const accepted = this.validator.acceptStageA(settled.value as StageAOutput);
        candidates.push(...accepted.capabilities);
        entityCandidates.push(...accepted.entities);
        for (const [ref, purpose] of accepted.purposes) purposes.set(ref, purpose);
        this.stages.push({ stage: "A", batch: index + 1, stateIds, status: "succeeded" });
      } else {
        const kind = settled.reason instanceof AiProviderError ? settled.reason.kind : "invalid_response";
        failures.push(kind);
        this.stages.push({ stage: "A", batch: index + 1, stateIds, status: "failed", error: kind });
      }
    });
    if (failures.length === batches.length) {
      throw providerFailure(results.find((r) => r.status === "rejected")?.reason, analysisId, this.usage.report, failures);
    }
    if (failures.length > 0) {
      this.warnings.push({
        code: "AI_BATCH_FAILED",
        message: "Some analysis batches failed; their states are not covered by this result.",
        details: { failedBatches: failures.length, reasons: [...new Set(failures)] }
      });
    }
    if (failures.includes("rate_limited")) {
      this.warnings.push({ code: "AI_RATE_LIMITED", message: "The AI provider rate limit was reached during the analysis." });
    }

    /* Stage C: deterministic consolidation */
    const consolidated = this.validator.consolidateCapabilities(candidates);
    let capabilities = consolidated.capabilities;
    const capabilityRenames = consolidated.renamed;
    const consolidatedEntities = this.validator.consolidateEntities(entityCandidates, capabilityRenames);
    let entities = consolidatedEntities.entities;

    /* Stages B + D: synthesis */
    let synthesis: SynthesisOutput | null = null;
    if (capabilities.length > 0) {
      try {
        synthesis = await this.client.generate(
          {
            purpose: "synthesis",
            system: SYNTHESIS_SYSTEM,
            user: observationBlock(
              `Prompt ${PROMPT_VERSION}. Consolidate this per-page analysis.`,
              synthesisPayload(context, capabilities, entities, purposes, this.config.maxInputTokensPerRequest)
            ),
            maxOutputTokens: this.config.maxOutputTokensPerRequest,
            parse: (content) => parseModelJson(synthesisOutputSchema, content)
          },
          this.callContext()
        );
        this.stages.push({ stage: "B+D", batch: 1, stateIds: [], status: "succeeded" });
      } catch (error) {
        const kind = error instanceof AiProviderError ? error.kind : "invalid_response";
        this.stages.push({ stage: "B+D", batch: 1, stateIds: [], status: "failed", error: kind });
        this.warnings.push({
          code: "AI_SYNTHESIS_FAILED",
          message: "Module grouping and the product profile could not be produced; capabilities and entities are returned ungrouped.",
          details: { reason: kind }
        });
      }
    } else {
      this.stages.push({ stage: "B+D", batch: 1, stateIds: [], status: "skipped" });
      this.warnings.push({ code: "NO_CAPABILITIES_VALIDATED", message: "No capability claim passed evidence validation." });
    }

    /* Apply model-proposed merges (validated). */
    if (synthesis) {
      const byKey = new Map(capabilities.map((c) => [c.key, c]));
      for (const group of synthesis.duplicates) {
        const keep = byKey.get(capabilityRenames.get(group.keep) ?? group.keep);
        if (!keep) continue;
        for (const key of group.merge) {
          const duplicate = byKey.get(capabilityRenames.get(key) ?? key);
          if (!duplicate || duplicate === keep) continue;
          const compatible = duplicate.action === keep.action || duplicate.action === "other" || keep.action === "other";
          if (!compatible) continue;
          this.validator.mergeInto(keep, duplicate);
          byKey.delete(duplicate.key);
          capabilityRenames.set(duplicate.key, keep.key);
        }
      }
      capabilities = capabilities.filter((c) => byKey.has(c.key));
      for (const entity of entities) entity.capabilityKeys = new Set([...entity.capabilityKeys].map((k) => capabilityRenames.get(k) ?? k));

      const entityByKey = new Map(entities.map((e) => [e.key, e]));
      for (const group of synthesis.entityDuplicates) {
        const keep = entityByKey.get(group.keep);
        if (!keep) continue;
        for (const key of group.merge) {
          const duplicate = entityByKey.get(key);
          if (!duplicate || duplicate === keep) continue;
          this.validator.mergeEntity(keep, duplicate);
          entityByKey.delete(key);
          consolidatedEntities.renamed.set(key, keep.key);
        }
      }
      entities = entities.filter((e) => entityByKey.has(e.key));
    }

    /* Modules and final records. */
    const capabilityKeySet = new Set(capabilities.map((c) => c.key));
    const moduleEntries = synthesis
      ? this.validator.acceptModules(
          synthesis.modules.map((m) => ({ ...m, capabilities: m.capabilities.map((k) => capabilityRenames.get(k) ?? k) })),
          capabilityKeySet
        )
      : [];
    const moduleOfCapability = new Map<string, string>();
    for (const entry of moduleEntries) for (const key of entry.capabilityKeys) moduleOfCapability.set(key, entry.module.moduleId);

    const capabilityIdByKey = new Map<string, string>();
    const finalCapabilities: BusinessCapability[] = [];
    const seenCapabilityIds = new Set<string>();
    for (const candidate of capabilities) {
      const finalised = this.validator.finaliseCapability(candidate, moduleOfCapability.get(candidate.key) ?? null);
      capabilityIdByKey.set(candidate.key, finalised.capabilityId);
      if (seenCapabilityIds.has(finalised.capabilityId)) continue;
      seenCapabilityIds.add(finalised.capabilityId);
      finalCapabilities.push(finalised);
    }
    for (const [from, to] of capabilityRenames) {
      const id = capabilityIdByKey.get(to);
      if (id) capabilityIdByKey.set(from, id);
    }

    const modules: BusinessModule[] = moduleEntries.map((entry) => {
      const capabilityIds = [...new Set(entry.capabilityKeys.map((key) => capabilityIdByKey.get(key)).filter((id): id is string => !!id))];
      const capabilityStates = finalCapabilities.filter((c) => capabilityIds.includes(c.capabilityId)).flatMap((c) => c.stateIds);
      const capabilityEvidence = finalCapabilities.filter((c) => capabilityIds.includes(c.capabilityId)).flatMap((c) => c.evidenceIds.slice(0, 3));
      return {
        ...entry.module,
        stateIds: [...new Set([...entry.module.stateIds, ...capabilityStates])],
        capabilityIds,
        evidenceIds: [...new Set([...entry.module.evidenceIds, ...capabilityEvidence])].slice(0, 40)
      };
    });

    const finalEntities: BusinessEntity[] = [];
    const entityIdByKey = new Map<string, string>();
    for (const candidate of entities) {
      const finalised = this.validator.finaliseEntity(candidate, capabilityIdByKey);
      entityIdByKey.set(candidate.key, finalised.entityId);
      const existing = finalEntities.find((e) => e.entityId === finalised.entityId);
      if (existing) continue;
      finalEntities.push(finalised);
    }

    const product = synthesis ? this.validator.acceptProduct(synthesis.product, context.application.titles) : null;
    const relationships = this.buildRelationships(synthesis, modules, moduleEntries, finalCapabilities, finalEntities, capabilityIdByKey, entityIdByKey);

    const stats = this.validator.stats;
    if (stats.invalidReferences > 0) {
      this.warnings.push({ code: "INVALID_AI_REFERENCES", message: "The model cited references that do not exist; they were discarded.", details: { count: stats.invalidReferences } });
    }
    if (stats.claimsRejected > 0) {
      this.warnings.push({ code: "AI_CLAIMS_REJECTED", message: "Some model claims had no valid evidence and were rejected (see unresolved).", details: { count: stats.claimsRejected } });
    }
    if (stats.verifiedClaimsIgnored > 0) {
      this.warnings.push({ code: "AI_VERIFIED_STATUS_IGNORED", message: "The model attempted to assign verified status; it was ignored.", details: { count: stats.verifiedClaimsIgnored } });
    }
    const exploration = this.session.result.session;
    if (exploration.status !== "completed") {
      this.warnings.push({
        code: "EXPLORATION_INCOMPLETE",
        message: "The analysed exploration session was not complete; the product understanding may be partial.",
        details: { explorationStatus: exploration.status, stopReason: exploration.stopReason }
      });
    }

    const uncertainties = [
      ...(synthesis?.uncertainties.filter(Boolean) ?? []),
      ...(stats.attributesDropped > 0 ? [`${stats.attributesDropped} proposed entity attributes were not found in the evidence and were removed.`] : []),
      ...(stats.statusDowngrades > 0 ? [`${stats.statusDowngrades} capabilities were downgraded to inferred for lack of direct supporting evidence.`] : [])
    ].slice(0, 20);

    const failedStages = this.stages.some((s) => s.status === "failed");
    const status: AnalysisStatus =
      failedStages || omittedStates > 0 || metrics.statesOmitted > 0 || finalCapabilities.length === 0 ? "partial" : "completed";

    return {
      status,
      product,
      modules,
      capabilities: finalCapabilities,
      entities: finalEntities,
      relationships,
      unresolved: this.validator.unresolved,
      uncertainties,
      evidence: { references: this.evidenceReferences([product?.evidenceIds ?? [], ...modules.map((m) => m.evidenceIds), ...finalCapabilities.map((c) => c.evidenceIds), ...finalEntities.map((e) => e.evidenceIds), ...relationships.map((r) => r.evidenceIds)]) },
      warnings: this.warnings,
      context: { ...metrics, batches: batches.length, promptVersion: PROMPT_VERSION },
      validation: stats,
      stages: this.stages
    };
  }

  private callContext() {
    return { budget: this.budget, usage: this.usage, ...(this.signal ? { signal: this.signal } : {}) };
  }

  private realStateId(ref: string): string {
    return this.compilation.aliases.get(ref)?.stateId ?? ref;
  }

  private contextWarnings(metrics: ContextMetrics): void {
    if (metrics.truncated) {
      this.warnings.push({
        code: "CONTEXT_TRUNCATED",
        message: "The compiled context exceeded its token budget; detail was reduced to fit.",
        details: { statesOmitted: metrics.statesOmitted, tokenBudget: metrics.tokenBudget }
      });
    }
    if (metrics.injectionFiltered > 0) {
      this.warnings.push({
        code: "PROMPT_INJECTION_FILTERED",
        message: "Website text that addressed an AI system was removed from the analysis context.",
        details: { count: metrics.injectionFiltered }
      });
    }
    if (metrics.personalDataRedactions > 0) {
      this.warnings.push({
        code: "PERSONAL_DATA_REDACTED",
        message: "Personal data found in website text was redacted before analysis.",
        details: { count: metrics.personalDataRedactions }
      });
    }
  }

  private buildRelationships(
    synthesis: SynthesisOutput | null,
    modules: BusinessModule[],
    moduleEntries: Array<{ module: Omit<BusinessModule, "capabilityIds">; capabilityKeys: string[] }>,
    capabilities: BusinessCapability[],
    entities: BusinessEntity[],
    capabilityIdByKey: Map<string, string>,
    entityIdByKey: Map<string, string>
  ): CandidateRelationship[] {
    const relationships = new Map<string, CandidateRelationship>();
    const add = (rel: CandidateRelationship | null) => {
      if (rel && !relationships.has(rel.relationshipId)) relationships.set(rel.relationshipId, rel);
    };
    const capabilityById = new Map(capabilities.map((c) => [c.capabilityId, c]));

    // Deterministic: module membership and capability -> entity links.
    for (const module of modules) {
      for (const id of module.capabilityIds) {
        add(relationship(module.moduleId, id, "CONTAINS", "inferred", capabilityById.get(id)?.evidenceIds.slice(0, 3) ?? []));
      }
    }
    for (const entity of entities) {
      for (const id of entity.capabilityIds) {
        const capability = capabilityById.get(id);
        if (!capability) continue;
        const shared = capability.elementIds.filter((e) => entity.evidenceIds.includes(e));
        add(relationship(id, entity.entityId, "OPERATES_ON", shared.length > 0 ? "observed" : "inferred", shared.length > 0 ? shared : [...capability.evidenceIds.slice(0, 2), ...entity.evidenceIds.slice(0, 2)]));
      }
    }
    // Deterministic: executed navigation between states of different modules.
    const moduleOfState = new Map<string, string>();
    for (const module of modules) for (const stateId of module.stateIds) if (!moduleOfState.has(stateId)) moduleOfState.set(stateId, module.moduleId);
    for (const entry of this.compilation.aliases.values()) {
      if (entry.kind !== "transition" || !entry.fromStateId || !entry.toStateId) continue;
      const from = moduleOfState.get(entry.fromStateId);
      const to = moduleOfState.get(entry.toStateId);
      if (from && to && from !== to) add(relationship(from, to, "NAVIGATES_TO", "observed", entry.evidenceIds));
    }

    // Model-proposed relationships: endpoints must exist.
    if (synthesis) {
      const ids = new Map<string, { id: string; evidenceIds: Set<string>; elementIds: Set<string> }>();
      const synthesisModuleKeys = new Map<string, string>();
      synthesis.modules.forEach((raw) => {
        const match = moduleEntries.find((entry) => entry.module.name.toLowerCase() === raw.name.trim().toLowerCase());
        if (match && raw.key) synthesisModuleKeys.set(raw.key, match.module.moduleId);
      });
      for (const module of modules) {
        const key = [...synthesisModuleKeys].find(([, id]) => id === module.moduleId)?.[0];
        if (key) ids.set(key, { id: module.moduleId, evidenceIds: new Set(module.evidenceIds), elementIds: new Set() });
      }
      for (const [key, id] of capabilityIdByKey) {
        const capability = capabilityById.get(id);
        if (capability) ids.set(key, { id, evidenceIds: new Set(capability.evidenceIds), elementIds: new Set(capability.elementIds) });
      }
      for (const [key, id] of entityIdByKey) {
        const entity = entities.find((e) => e.entityId === id);
        if (entity) ids.set(key, { id, evidenceIds: new Set(entity.evidenceIds), elementIds: new Set(entity.evidenceIds) });
      }
      for (const raw of synthesis.relationships.slice(0, 60)) add(this.validator.acceptRelationship(raw, ids));
    }
    return [...relationships.values()].slice(0, 200);
  }

  private evidenceReferences(groups: string[][]): EvidenceReference[] {
    const wanted = new Set(groups.flat());
    const byEvidence = new Map<string, EvidenceReference>();
    for (const entry of this.compilation.aliases.values()) {
      for (const id of entry.evidenceIds) {
        if (!wanted.has(id) || byEvidence.has(id)) continue;
        const kind: EvidenceReference["kind"] = id.startsWith("int_") ? "interaction" : entry.kind === "state" ? "page_capture" : "element";
        byEvidence.set(id, {
          evidenceId: id,
          kind,
          label: kind === "interaction" ? `interaction: ${entry.label}` : entry.label,
          stateId: entry.stateId,
          ...(kind === "element" && entry.elementType ? { elementType: entry.elementType } : {})
        });
      }
    }
    return [...byEvidence.values()];
  }
}

/* ------------------------------------------------------------------------- */
/* Batching                                                                   */
/* ------------------------------------------------------------------------- */

function compactNavigation(context: CompiledContext) {
  return context.navigation.map((group) => ({ ref: group.ref, name: group.name, items: group.items }));
}

export function batchPayload(context: CompiledContext, states: CompiledState[]) {
  const refs = new Set(states.map((s) => s.ref));
  return {
    application: context.application,
    navigation: compactNavigation(context),
    globalControls: context.globalControls,
    states,
    transitions: context.transitions.filter((t) => refs.has(t.from) || refs.has(t.to)),
    restricted: context.restricted.filter((r) => states.some((s) => JSON.stringify(s).includes(`"${r.ref}"`)))
  };
}

/**
 * Packs page groups (a navigation state and its interaction states) into as
 * few requests as the per-request token limit allows, never more than
 * maxBatches. States that do not fit are reported as omitted.
 */
export function planBatches(
  context: CompiledContext,
  maxInputTokens: number,
  maxBatches: number
): { batches: CompiledState[][]; omittedStates: number } {
  const overhead = estimateTokens(STAGE_A_SYSTEM) + estimateTokens(JSON.stringify(batchPayload(context, []))) + 120;
  const capacity = Math.max(500, maxInputTokens - overhead);

  const groups: CompiledState[][] = [];
  for (const state of context.states) {
    if (state.trigger === "interaction" && groups.length > 0 && state.parent && groups.at(-1)!.some((s) => s.ref === state.parent)) {
      groups.at(-1)!.push(state);
    } else {
      groups.push([state]);
    }
  }

  const batches: CompiledState[][] = [];
  let current: CompiledState[] = [];
  let currentSize = 0;
  const sizeOf = (states: CompiledState[]) => estimateTokens(JSON.stringify(states)) + 40;
  for (const group of groups) {
    // A group larger than one request is split state by state.
    const units = sizeOf(group) > capacity ? group.map((s) => [s]) : [group];
    for (const unit of units) {
      const size = sizeOf(unit);
      if (current.length > 0 && currentSize + size > capacity) {
        batches.push(current);
        current = [];
        currentSize = 0;
      }
      current.push(...unit);
      currentSize += size;
    }
  }
  if (current.length > 0) batches.push(current);

  const kept = batches.slice(0, maxBatches);
  const omittedStates = batches.slice(maxBatches).reduce((sum, batch) => sum + batch.length, 0);
  return { batches: kept, omittedStates };
}

function synthesisPayload(
  context: CompiledContext,
  capabilities: CandidateCapability[],
  entities: CandidateEntity[],
  purposes: Map<string, string>,
  maxInputTokens: number
) {
  const stateOf = (c: CandidateCapability) => [...c.aliases].filter((a) => a.startsWith("s"));
  const payload = {
    application: context.application,
    navigation: context.navigation.map((group) => ({ name: group.name, items: group.items.map((item) => ({ label: item.label, ...(item.to ? { to: item.to } : {}) })) })),
    states: context.states.map((s) => ({ ref: s.ref, title: s.title, path: s.path, ...(purposes.get(s.ref) ? { purpose: purposes.get(s.ref) } : {}) })),
    capabilities: capabilities.map((c) => ({ id: c.key, name: c.name, action: c.action, states: stateOf(c) })),
    entities: entities.map((e) => ({ id: e.key, name: e.name, attributes: e.attributes.slice(0, 10) })),
    transitions: context.transitions.slice(0, 60).map((t) => ({ ref: t.ref, from: t.from, to: t.to, kind: t.kind }))
  };
  const limit = maxInputTokens - estimateTokens(SYNTHESIS_SYSTEM) - 100;
  while (estimateTokens(JSON.stringify(payload)) > limit && payload.transitions.length > 0) payload.transitions.splice(-10);
  while (estimateTokens(JSON.stringify(payload)) > limit && payload.states.length > 1) payload.states.pop();
  return payload;
}

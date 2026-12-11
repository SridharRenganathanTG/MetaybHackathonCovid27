import type { CapabilityProfile, DemoReadiness, NavigationStep, ProductGraph } from "../graph/product-graph.types.js";
import { looksLikeInjection, TextCleaner } from "../intelligence/context-compiler.js";
import { lexicalSupport } from "../intelligence/evidence-validator.js";
import type { UsageReport } from "../intelligence/ai/ai-client.js";
import type { PlannerOutput } from "./planner-prompt.js";
import { PLANNER_VERSION } from "./planner-prompt.js";
import type { WorkflowConfig } from "./workflow.config.js";
import { validateWorkflow } from "./workflow-integrity.js";
import {
  COVERAGE_CLASSES,
  type CoverageClass,
  type DemonstrationWorkflow,
  type EscalationReason,
  type ExpertiseCategory,
  type FailurePolicy,
  type HumanAssistanceRequest,
  type InterpretedObjective,
  type SelectedCapability,
  type StepStateRef,
  type StepType,
  type WorkflowStep,
  type WorkflowWarning
} from "./workflow.types.js";

/**
 * Deterministic workflow compiler (Phase 5). Input: the stored product graph
 * and the model's validated selection (capability node ids per objective plus
 * a proposed order). Output: an ordered plan whose browser steps are copied
 * verbatim from executed navigation paths in the graph.
 *
 * - Only READY_FOR_READ_ONLY_DEMO capabilities produce browser steps.
 * - Each step reuses the execution method recorded during discovery.
 * - A path is continued from the current state only when that state lies on
 *   the capability's recorded path; otherwise the plan resets to the start URL.
 * - Coverage, escalations, timeouts and failure policies are rule-based.
 */

export interface CompileInput {
  graph: ProductGraph;
  workflowId: string;
  requirement: string;
  plan: PlannerOutput;
  /** Catalogue reference -> capability node id. */
  refs: Map<string, string>;
  config: WorkflowConfig;
  createdAt: Date;
  usage: UsageReport;
  cached: boolean;
}

const COVERAGE_RANK: CoverageClass[] = [
  "SUPPORTED_FOR_DEMO",
  "REQUIRES_VALIDATION",
  "OBSERVED_NOT_VERIFIED",
  "REQUIRES_AUTHENTICATION",
  "REQUIRES_HUMAN_ASSISTANCE",
  "NOT_DISCOVERED"
];
const NON_MUTATING = new Set(["view", "navigate", "search"]);
/** Share of a model-proposed question's content words that must appear in the requirement. */
const QUESTION_SUPPORT = 0.5;
const ESTIMATE_MS: Record<StepType, number> = {
  OPEN_START_URL: 3_000,
  NAVIGATE: 3_000,
  SAFE_INTERACTION: 1_500,
  ASSERT_STATE: 1_000,
  EXPLAIN_CAPABILITY: 15_000,
  REQUEST_HUMAN_ASSISTANCE: 0,
  COMPLETE: 0
};
const POLICIES: Record<StepType, FailurePolicy> = {
  OPEN_START_URL: { onFailure: "ABORT", maxRetries: 1 },
  NAVIGATE: { onFailure: "RETRY_THEN_RESET", maxRetries: 1 },
  SAFE_INTERACTION: { onFailure: "RETRY_THEN_RESET", maxRetries: 1 },
  ASSERT_STATE: { onFailure: "SKIP_CAPABILITY", maxRetries: 0 },
  EXPLAIN_CAPABILITY: { onFailure: "CONTINUE", maxRetries: 0 },
  REQUEST_HUMAN_ASSISTANCE: { onFailure: "CONTINUE", maxRetries: 0 },
  COMPLETE: { onFailure: "CONTINUE", maxRetries: 0 }
};

export function coverageFor(readiness: DemoReadiness): CoverageClass {
  switch (readiness) {
    case "READY_FOR_READ_ONLY_DEMO":
      return "SUPPORTED_FOR_DEMO";
    case "REQUIRES_VALIDATION":
      return "REQUIRES_VALIDATION";
    case "INSUFFICIENT_EVIDENCE":
      return "OBSERVED_NOT_VERIFIED";
    case "REQUIRES_AUTHENTICATION":
      return "REQUIRES_AUTHENTICATION";
    case "REQUIRES_HUMAN_APPROVAL":
    case "BLOCKED_BY_POLICY":
      return "REQUIRES_HUMAN_ASSISTANCE";
  }
}

function escalationFor(readiness: DemoReadiness): { reason: EscalationReason; expertise: ExpertiseCategory } {
  switch (readiness) {
    case "BLOCKED_BY_POLICY":
      return { reason: "RESTRICTED_FUNCTIONALITY", expertise: "SOLUTIONS_ENGINEER" };
    case "REQUIRES_HUMAN_APPROVAL":
      return { reason: "STATE_CHANGING_ACTION", expertise: "SOLUTIONS_ENGINEER" };
    case "REQUIRES_AUTHENTICATION":
      return { reason: "AUTHENTICATION_REQUIRED", expertise: "ACCOUNT_ADMINISTRATOR" };
    default:
      return { reason: "INSUFFICIENT_EVIDENCE", expertise: "PRODUCT_SPECIALIST" };
  }
}

export function workflowScope(workflowId: string): string {
  return `w${workflowId.replace(/[^0-9a-f]/gi, "").slice(0, 12).toLowerCase()}`;
}

export function compileWorkflow(input: CompileInput): DemonstrationWorkflow {
  return new Compiler(input).compile();
}

class Compiler {
  private readonly graph: ProductGraph;
  private readonly scope: string;
  private readonly cleaner = new TextCleaner();
  private readonly capabilities: Map<string, CapabilityProfile>;
  private readonly warnings: WorkflowWarning[] = [];
  private readonly steps: WorkflowStep[] = [];
  private readonly escalations: HumanAssistanceRequest[] = [];
  private readonly unresolved: DemonstrationWorkflow["unresolved"] = [];
  private unknownRefs = 0;
  private filteredOutput = 0;
  private questionsDropped = 0;
  private currentState: string | null = null;
  private lastDemonstrated: string | null = null;
  private estimatedMs = 0;
  readonly optimisation = { reusedPathSteps: 0, resets: 0, navigationSkippedAlreadyThere: 0 };

  constructor(private readonly input: CompileInput) {
    this.graph = input.graph;
    this.scope = workflowScope(input.workflowId);
    this.capabilities = new Map(this.graph.capabilities.map((c) => [c.nodeId, c]));
  }

  compile(): DemonstrationWorkflow {
    const { plan, requirement } = this.input;
    if (looksLikeInjection(requirement)) {
      this.warnings.push({
        code: "PROMPT_INJECTION_SUSPECTED",
        message: "The requirement contains instruction-like text. It was treated as data; only capabilities from the graph can be selected."
      });
    }
    const objectives = this.interpret(plan);
    const order = this.presentationOrder(plan, objectives);
    const selected = this.select(objectives, order);

    // Browser steps for demonstrable capabilities, inline escalations for the rest.
    let shown = 0;
    for (const capability of order) {
      const entry = selected.get(capability.nodeId)!;
      if (capability.readiness === "READY_FOR_READ_ONLY_DEMO") {
        const outcome = shown >= this.input.config.maxCapabilities ? "limit" : this.demonstrate(capability);
        if (outcome !== "added") {
          this.unresolved.push({
            capabilityNodeId: capability.nodeId,
            objectiveId: entry.objectiveIds[0] ?? null,
            reason: outcome === "limit" ? "Workflow capability, step or duration limit reached." : "No executed navigation path."
          });
          continue;
        }
        shown += 1;
        entry.demonstrated = true;
        entry.presentationOrder = shown;
      } else {
        this.escalate({
          capability,
          objective: objectives.find((o) => o.objectiveId === entry.objectiveIds[0]) ?? null,
          ...escalationFor(capability.readiness),
          explanation: `"${capability.name}" is classified ${capability.readiness}: ${capability.readinessReasons.join(" ")}`,
          question: null
        });
      }
    }

    // Objective-level escalations: nothing discovered, or a state change was requested.
    for (const objective of objectives) {
      const changeNotCovered =
        objective.requestsStateChange && !objective.capabilityNodeIds.some((id) => !NON_MUTATING.has(this.capabilities.get(id)!.action));
      if (changeNotCovered) {
        this.escalate({
          capability: null,
          objective,
          reason: "STATE_CHANGING_ACTION",
          expertise: "SOLUTIONS_ENGINEER",
          explanation:
            "The prospect asked to change data. No matching data-changing capability was observed (this does not mean the product lacks it), and automated demonstrations are read-only: a person must show this in a prepared environment.",
          question: objective.text
        });
      } else if (objective.coverage === "NOT_DISCOVERED") {
        this.escalate({
          capability: null,
          objective,
          reason: "INSUFFICIENT_EVIDENCE",
          expertise: "PRODUCT_SPECIALIST",
          explanation: "No discovered capability matches this objective. It was not observed during discovery; this does not mean the product lacks it.",
          question: objective.text
        });
      }
    }
    for (const question of plan.questions) {
      const textValue = this.clean(question.question, 300);
      if (!textValue) continue;
      // Keep only questions grounded in the prospect's own words, and not ones already escalated as an objective.
      if (lexicalSupport(textValue, [this.input.requirement]) < QUESTION_SUPPORT) {
        this.questionsDropped += 1;
        continue;
      }
      if (this.escalations.some((e) => e.objectiveId === this.objectiveIdFor(question.objective) && e.capability === null)) continue;
      this.escalate({
        capability: null,
        objective: objectives.find((o) => o.objectiveId === this.objectiveIdFor(question.objective)) ?? null,
        reason: "BUSINESS_QUESTION",
        expertise: "PRODUCT_SPECIALIST",
        explanation: "A business question that the discovered screens cannot answer.",
        question: textValue
      });
    }

    this.push({ type: "COMPLETE", capability: null, expectedOutcome: "The demonstration plan is finished." });
    return this.finish(objectives, [...selected.values()]);
  }

  /* ----------------------------------------------------------------------- */

  private clean(value: string, max: number): string {
    const text = this.cleaner.clean(value, max);
    if (!text && value.trim()) this.filteredOutput += 1;
    return text;
  }

  private objectiveIdFor(key: string): string {
    return `${this.scope}:o:${key.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 20) || "x"}`;
  }

  private interpret(plan: PlannerOutput): InterpretedObjective[] {
    const objectives: InterpretedObjective[] = [];
    const seen = new Set<string>();
    plan.objectives.forEach((raw, index) => {
      let objectiveId = this.objectiveIdFor(raw.key || `o${index + 1}`);
      if (seen.has(objectiveId)) objectiveId = this.objectiveIdFor(`o${index + 1}x`);
      seen.add(objectiveId);
      const ids: string[] = [];
      for (const reference of raw.capabilities) {
        const nodeId = this.input.refs.get(reference);
        if (!nodeId || !this.capabilities.has(nodeId)) {
          this.unknownRefs += 1;
          continue;
        }
        if (!ids.includes(nodeId)) ids.push(nodeId);
      }
      objectives.push(this.classify(objectiveId, this.clean(raw.text, 300) || `Objective ${index + 1}`, ids, raw.requestsStateChange, raw.uncertainties.map((u) => this.clean(u, 200)).filter(Boolean)));
    });
    if (objectives.length === 0) {
      objectives.push(this.classify(this.objectiveIdFor("o1"), this.clean(this.input.requirement, 300) || "Requirement", [], false, ["The requirement could not be interpreted into objectives."]));
    }
    return objectives;
  }

  private classify(objectiveId: string, text: string, ids: string[], requestsStateChange: boolean, uncertainties: string[]): InterpretedObjective {
    const capabilities = ids.map((id) => this.capabilities.get(id)!);
    // For a requested state change only data-changing capabilities answer it; read-only ones are context.
    const relevant = requestsStateChange ? capabilities.filter((c) => !NON_MUTATING.has(c.action)) : capabilities;
    const classes = relevant.map((c) => coverageFor(c.readiness));
    const coverage = classes.length === 0 ? "NOT_DISCOVERED" : COVERAGE_RANK.find((c) => classes.includes(c))!;
    const partial = capabilities.length > 0 && capabilities.some((c) => c.readiness !== "READY_FOR_READ_ONLY_DEMO") && capabilities.some((c) => c.readiness === "READY_FOR_READ_ONLY_DEMO");
    const explanation =
      coverage === "NOT_DISCOVERED"
        ? capabilities.length > 0
          ? "Only read-only screens related to this objective were discovered; the requested change was not observed. This does not mean the product lacks it."
          : "Not observed during discovery. This does not mean the product lacks it."
        : coverage === "SUPPORTED_FOR_DEMO"
          ? "Discovery reached the related screens over executed, read-only steps; they can be shown. This shows the interface, not a verified business outcome."
          : `Related capabilities were discovered but are not demonstrable automatically (${[...new Set(relevant.map((c) => c.readiness))].join(", ")}).`;
    return {
      objectiveId,
      text,
      capabilityNodeIds: ids,
      coverage,
      partial,
      requestsStateChange,
      explanation,
      evidenceIds: [...new Set(capabilities.flatMap((c) => c.evidenceIds))].slice(0, 20),
      uncertainties: [...uncertainties, ...capabilities.flatMap((c) => c.uncertainties)].slice(0, 6)
    };
  }

  /** The model's order over known, selected capabilities; anything it left out follows in objective order. */
  private presentationOrder(plan: PlannerOutput, objectives: InterpretedObjective[]): CapabilityProfile[] {
    const selected = new Set(objectives.flatMap((o) => o.capabilityNodeIds));
    const ordered: string[] = [];
    for (const reference of plan.order) {
      const nodeId = this.input.refs.get(reference);
      if (!nodeId) {
        this.unknownRefs += 1;
        continue;
      }
      if (selected.has(nodeId) && !ordered.includes(nodeId)) ordered.push(nodeId);
    }
    for (const id of objectives.flatMap((o) => o.capabilityNodeIds)) if (!ordered.includes(id)) ordered.push(id);
    return ordered.map((id) => this.capabilities.get(id)!);
  }

  private select(objectives: InterpretedObjective[], order: CapabilityProfile[]): Map<string, SelectedCapability> {
    const selected = new Map<string, SelectedCapability>();
    for (const capability of order) {
      selected.set(capability.nodeId, {
        nodeId: capability.nodeId,
        capabilityId: capability.capabilityId,
        name: capability.name,
        moduleName: capability.moduleName,
        action: capability.action,
        risk: capability.risk,
        readiness: capability.readiness,
        objectiveIds: objectives.filter((o) => o.capabilityNodeIds.includes(capability.nodeId)).map((o) => o.objectiveId),
        presentationOrder: null,
        demonstrated: false
      });
    }
    return selected;
  }

  /* ----------------------------------------------------------------------- */
  /* Steps                                                                     */
  /* ----------------------------------------------------------------------- */

  /** Adds navigation, assertion and explanation for one capability. */
  private demonstrate(capability: CapabilityProfile): "added" | "limit" | "unresolved" {
    const path = capability.navigation.candidates[0]?.steps ?? [];
    if (path.length === 0) return "unresolved";
    const target = path[path.length - 1]!.toStateNodeId;
    let route: NavigationStep[];
    if (this.currentState === target) {
      route = [];
      this.optimisation.navigationSkippedAlreadyThere += 1;
    } else {
      const index = this.currentState ? path.findIndex((s) => s.toStateNodeId === this.currentState) : -1;
      if (index >= 0) {
        route = path.slice(index + 1);
        this.optimisation.reusedPathSteps += index + 1;
      } else {
        route = path;
        if (this.currentState !== null) this.optimisation.resets += 1;
      }
    }

    const planned: Array<() => void> = [];
    let steps = 0;
    let duration = 0;
    for (const step of route) {
      const type: StepType = step.action === "open_start_url" ? "OPEN_START_URL" : step.action === "navigate" ? "NAVIGATE" : "SAFE_INTERACTION";
      steps += 1;
      duration += ESTIMATE_MS[type];
      planned.push(() => this.pushPathStep(type, step, capability));
    }
    steps += 2;
    duration += ESTIMATE_MS.ASSERT_STATE + ESTIMATE_MS.EXPLAIN_CAPABILITY;
    // Reserve one step for COMPLETE.
    if (this.steps.length + steps + 1 > this.input.config.maxSteps || this.estimatedMs + duration > this.input.config.maxDurationMs) {
      return "limit";
    }
    for (const add of planned) add();
    this.push({
      type: "ASSERT_STATE",
      capability,
      source: target,
      target,
      reference: { kind: "state", edgeId: null, interactionId: null },
      evidenceIds: this.stateEvidence(target),
      expectedOutcome: `The current screen matches the recorded state ${this.stateRef(target).title} (${this.stateRef(target).path}).`
    });
    this.push({
      type: "EXPLAIN_CAPABILITY",
      capability,
      source: target,
      target,
      reference: { kind: "capability", edgeId: null, interactionId: null },
      evidenceIds: capability.evidenceIds.slice(0, 10),
      expectedOutcome: `The presenter explains "${capability.name}" on the current screen.`,
      narration: {
        name: capability.name,
        description: capability.description,
        businessPurpose: capability.businessPurpose,
        entities: capability.entityNodeIds.map((id) => this.graph.nodes.find((n) => n.id === id)?.label ?? "").filter(Boolean),
        highlightElementNodeIds: capability.targetElements.filter((e) => e.interaction !== "blocked").map((e) => e.nodeId).slice(0, 5)
      }
    });
    this.currentState = target;
    this.lastDemonstrated = capability.nodeId;
    return "added";
  }

  private pushPathStep(type: StepType, step: NavigationStep, capability: CapabilityProfile): void {
    this.push({
      type,
      capability,
      source: step.fromStateNodeId,
      target: step.toStateNodeId,
      reference: {
        kind: type === "OPEN_START_URL" ? "start_url" : type === "NAVIGATE" ? "navigation_edge" : "interaction_edge",
        edgeId: step.edgeId,
        interactionId: step.interactionId ?? null
      },
      executionMethod: step.executedAs,
      url: step.url,
      interactionAction: step.action === "expand" || step.action === "switch_tab" ? step.action : null,
      element: step.element ? { nodeId: step.element.nodeId, label: step.element.label, elementType: step.element.elementType } : null,
      locators: step.element?.locators ?? [],
      evidenceIds: step.evidenceIds,
      expectedOutcome:
        type === "OPEN_START_URL"
          ? `The start page loads and shows ${this.stateRef(step.toStateNodeId).title}.`
          : type === "NAVIGATE"
            ? `Loading ${step.url ?? "the recorded URL"} shows ${this.stateRef(step.toStateNodeId).title} (${this.stateRef(step.toStateNodeId).path}).`
            : `Clicking "${step.element?.label ?? "the recorded element"}" (${step.action}) shows the recorded state without changing data.`
    });
    this.currentState = step.toStateNodeId;
  }

  private push(spec: {
    type: StepType;
    capability: CapabilityProfile | null;
    source?: string | null;
    target?: string | null;
    reference?: WorkflowStep["reference"];
    executionMethod?: WorkflowStep["executionMethod"];
    url?: string | null;
    interactionAction?: WorkflowStep["interactionAction"];
    element?: WorkflowStep["element"];
    locators?: WorkflowStep["locators"];
    evidenceIds?: string[];
    expectedOutcome: string;
    narration?: WorkflowStep["narration"];
    escalationId?: string;
  }): WorkflowStep {
    const sequence = this.steps.length + 1;
    const config = this.input.config;
    const timeoutMs =
      spec.type === "OPEN_START_URL" || spec.type === "NAVIGATE"
        ? config.navigationTimeoutMs
        : spec.type === "SAFE_INTERACTION"
          ? config.interactionTimeoutMs
          : spec.type === "ASSERT_STATE"
            ? config.assertionTimeoutMs
            : 0;
    const step: WorkflowStep = {
      stepId: `${this.scope}:s${sequence}`,
      sequence,
      type: spec.type,
      executable: spec.type === "OPEN_START_URL" || spec.type === "NAVIGATE" || spec.type === "SAFE_INTERACTION" || spec.type === "ASSERT_STATE",
      capabilityNodeId: spec.capability?.nodeId ?? null,
      capabilityName: spec.capability?.name ?? null,
      expectedSourceState: spec.source ? this.stateRef(spec.source) : null,
      expectedTargetState: spec.target ? this.stateRef(spec.target) : null,
      reference: spec.reference ?? { kind: "none", edgeId: null, interactionId: null },
      executionMethod: spec.executionMethod ?? null,
      url: spec.url ?? null,
      interactionAction: spec.interactionAction ?? null,
      element: spec.element ?? null,
      locators: spec.locators ?? [],
      evidenceIds: spec.evidenceIds ?? [],
      risk: spec.capability?.risk ?? null,
      timeoutMs,
      expectedOutcome: spec.expectedOutcome,
      failurePolicy: POLICIES[spec.type],
      ...(spec.narration ? { narration: spec.narration } : {}),
      ...(spec.escalationId ? { escalationId: spec.escalationId } : {})
    };
    this.steps.push(step);
    this.estimatedMs += ESTIMATE_MS[spec.type];
    return step;
  }

  private stateRef(nodeId: string): StepStateRef {
    const node = this.graph.nodes.find((n) => n.id === nodeId);
    const headings = Array.isArray(node?.properties.headings) ? node.properties.headings : [];
    return {
      nodeId,
      path: typeof node?.properties.path === "string" ? node.properties.path : "",
      // Record pages are labelled by their path pattern (e.g. /blog/:id), never their title: no title to compare there.
      title: node?.label && !node.label.includes(":id") ? node.label : "",
      headings: headings.map((h) => h.replace(/^#+\s*/, "").trim()).filter(Boolean).slice(0, 3),
      elements: this.observedElements(nodeId)
    };
  }

  private elementRoles: Map<string, { role: string; name: string }> | null = null;

  /** Elements recorded in a state (OBSERVED_ON edges) that have a role locator: what should be visible there. */
  private observedElements(stateNodeId: string): { role: string; name: string }[] {
    if (!this.elementRoles) {
      this.elementRoles = new Map();
      const elements = [
        ...this.graph.capabilities.flatMap((c) => c.targetElements),
        ...this.graph.capabilities.flatMap((c) => c.navigation.candidates.flatMap((p) => p.steps.flatMap((s) => (s.element ? [s.element] : []))))
      ];
      for (const element of elements) {
        const role = element.locators.find((l) => l.strategy === "role" && l.role && l.value);
        if (role && !this.elementRoles.has(element.nodeId)) this.elementRoles.set(element.nodeId, { role: role.role!, name: role.value });
      }
    }
    const found: { role: string; name: string }[] = [];
    for (const edge of this.graph.edges) {
      if (edge.type !== "OBSERVED_ON" || edge.target !== stateNodeId) continue;
      const element = this.elementRoles.get(edge.source);
      if (element && !found.some((f) => f.role === element.role && f.name === element.name)) found.push(element);
      if (found.length === 3) break;
    }
    return found;
  }

  private stateEvidence(nodeId: string): string[] {
    return this.graph.nodes.find((n) => n.id === nodeId)?.evidenceIds.slice(0, 3) ?? [];
  }

  private escalate(spec: {
    capability: CapabilityProfile | null;
    objective: InterpretedObjective | null;
    reason: EscalationReason;
    expertise: ExpertiseCategory;
    explanation: string;
    question: string | null;
  }): void {
    if (spec.capability && this.escalations.some((e) => e.capability?.nodeId === spec.capability!.nodeId)) return;
    if (this.steps.length + 2 > this.input.config.maxSteps) {
      this.unresolved.push({ capabilityNodeId: spec.capability?.nodeId ?? null, objectiveId: spec.objective?.objectiveId ?? null, reason: "Workflow step limit reached before this escalation." });
      return;
    }
    const escalationId = `${this.scope}:h${this.escalations.length + 1}`;
    const evidenceIds = new Set(spec.capability ? spec.capability.evidenceIds : spec.objective?.evidenceIds ?? []);
    const step = this.push({
      type: "REQUEST_HUMAN_ASSISTANCE",
      capability: spec.capability,
      reference: { kind: "escalation", edgeId: null, interactionId: null },
      evidenceIds: [...evidenceIds].slice(0, 10),
      expectedOutcome: "A human expert answers or demonstrates this part; the automated demonstration does not perform it.",
      escalationId
    });
    this.escalations.push({
      escalationId,
      status: "pending",
      requirement: this.input.requirement,
      objectiveId: spec.objective?.objectiveId ?? null,
      objective: spec.objective?.text ?? null,
      capability: spec.capability
        ? { nodeId: spec.capability.nodeId, name: spec.capability.name, readiness: spec.capability.readiness, risk: spec.capability.risk, action: spec.capability.action }
        : null,
      reason: spec.reason,
      explanation: spec.explanation,
      question: spec.question,
      evidence: this.graph.evidence.filter((e) => evidenceIds.has(e.evidenceId)).slice(0, 10),
      suggestedExpertise: spec.expertise,
      context: {
        graphId: this.graph.graphId,
        workflowId: this.input.workflowId,
        productName: this.graph.product.displayName,
        stepId: step.stepId,
        afterCapabilityNodeId: this.lastDemonstrated,
        expectedStateNodeId: this.currentState
      }
    });
  }

  /* ----------------------------------------------------------------------- */

  private finish(objectives: InterpretedObjective[], selected: SelectedCapability[]): DemonstrationWorkflow {
    const { config } = this.input;
    if (this.unknownRefs > 0) {
      this.warnings.push({ code: "UNKNOWN_CAPABILITY_REFERENCES", message: "The model referenced capabilities that are not in the graph; they were ignored.", details: { count: this.unknownRefs } });
    }
    if (this.questionsDropped > 0) {
      this.warnings.push({ code: "AI_OUTPUT_FILTERED", message: "Model-proposed questions that the prospect did not ask were dropped.", details: { questions: this.questionsDropped } });
    }
    if (this.filteredOutput > 0) {
      this.warnings.push({ code: "AI_OUTPUT_FILTERED", message: "Model text that looked like instructions or personal data was removed.", details: { count: this.filteredOutput } });
    }
    const notDiscovered = objectives.filter((o) => o.coverage === "NOT_DISCOVERED").length;
    if (notDiscovered > 0) {
      this.warnings.push({ code: "NOT_DISCOVERED", message: "Some objectives match no discovered capability. That is not evidence that the product lacks them.", details: { count: notDiscovered } });
    }
    const notDemonstrable = selected.filter((s) => s.readiness !== "READY_FOR_READ_ONLY_DEMO").length;
    if (notDemonstrable > 0) {
      this.warnings.push({ code: "CAPABILITIES_NOT_DEMONSTRABLE", message: "Some selected capabilities cannot be shown automatically; human assistance was requested.", details: { count: notDemonstrable } });
    }
    if (this.unresolved.some((u) => u.reason.includes("limit"))) {
      this.warnings.push({ code: "WORKFLOW_LIMIT_REACHED", message: "The workflow reached its step or duration limit; remaining capabilities were not added.", details: { maxSteps: config.maxSteps, maxDurationMs: config.maxDurationMs } });
    }
    const executable = this.steps.some((s) => s.executable);
    if (!executable) this.warnings.push({ code: "NO_EXECUTABLE_STEPS", message: "No requested capability can be demonstrated automatically." });
    if (this.graph.status !== "complete") this.warnings.push({ code: "GRAPH_PARTIAL", message: "The product graph is partial; coverage may be understated." });

    const coverage = Object.fromEntries(COVERAGE_CLASSES.map((c) => [c, objectives.filter((o) => o.coverage === c).length])) as Record<CoverageClass, number>;
    const createdAt = this.input.createdAt;
    const expiresAt = Math.min(createdAt.getTime() + config.ttlMs, Date.parse(this.graph.expiresAt));
    const workflow: DemonstrationWorkflow = {
      workflowId: this.input.workflowId,
      graphId: this.graph.graphId,
      requirement: this.input.requirement,
      createdAt: createdAt.toISOString(),
      expiresAt: new Date(expiresAt).toISOString(),
      status: !executable ? "escalation_only" : this.escalations.length > 0 || this.unresolved.length > 0 ? "partial" : "ready",
      objectives,
      selectedCapabilities: selected,
      coverage,
      steps: this.steps,
      humanAssistance: this.escalations,
      unresolved: this.unresolved,
      warnings: this.warnings,
      estimatedDurationMs: this.estimatedMs,
      limits: { maxSteps: config.maxSteps, maxDurationMs: config.maxDurationMs, maxCapabilities: config.maxCapabilities },
      optimisation: this.optimisation,
      aiUsage: { ...this.input.usage, cached: this.input.cached },
      validation: { valid: true, errors: [], checkedSteps: 0 },
      plannerVersion: PLANNER_VERSION
    };
    workflow.validation = validateWorkflow(workflow, this.graph);
    return workflow;
  }
}

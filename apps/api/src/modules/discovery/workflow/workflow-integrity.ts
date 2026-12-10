import type { ProductGraph } from "../graph/product-graph.types.js";
import { BROWSER_STEP_TYPES, STEP_TYPES, type DemonstrationWorkflow, type WorkflowIntegrity } from "./workflow.types.js";

const LOCATOR_STRATEGIES = new Set(["testId", "role", "label", "placeholder", "text", "css", "cssPath"]);
const DEMO_ACTIONS = new Set(["view", "navigate"]);

/**
 * Deterministic integrity checks of a compiled workflow against its graph.
 * Any error means the workflow is rejected (not stored). Browser steps must:
 * belong to a READY_FOR_READ_ONLY_DEMO, low-risk, read-only capability;
 * replay an executed graph edge with the recorded execution method; stay on
 * the product's origin; and chain from state to state without gaps.
 */
export function validateWorkflow(workflow: DemonstrationWorkflow, graph: ProductGraph): WorkflowIntegrity {
  const errors: string[] = [];
  const fail = (message: string) => {
    if (errors.length < 50) errors.push(message);
  };
  const capabilities = new Map(graph.capabilities.map((c) => [c.nodeId, c]));
  const states = new Set(graph.nodes.filter((n) => n.type === "APPLICATION_STATE").map((n) => n.id));
  const edges = new Map(graph.edges.map((e) => [e.id, e]));
  const evidence = new Set(graph.evidence.map((e) => e.evidenceId));
  const interactions = new Map(graph.nodes.filter((n) => n.type === "INTERACTION").map((n) => [n.sourceId, n]));
  const escalations = new Map(workflow.humanAssistance.map((h) => [h.escalationId, h]));
  if (workflow.graphId !== graph.graphId) fail("Workflow belongs to another graph");

  const sameOrigin = (url: string | null) => {
    try {
      return url !== null && new URL(url).origin === graph.product.origin;
    } catch {
      return false;
    }
  };

  const stepIds = new Set<string>();
  let current: string | null = null;
  workflow.steps.forEach((step, index) => {
    const at = `Step ${step.sequence} (${step.type})`;
    if (stepIds.has(step.stepId)) fail(`${at}: duplicate step id`);
    stepIds.add(step.stepId);
    if (step.sequence !== index + 1) fail(`${at}: sequence is not contiguous`);
    if (!STEP_TYPES.includes(step.type)) fail(`${at}: unknown step type`);
    if (step.executable !== BROWSER_STEP_TYPES.has(step.type)) fail(`${at}: executable flag disagrees with the step type`);
    const capability = step.capabilityNodeId ? capabilities.get(step.capabilityNodeId) : undefined;
    if (step.capabilityNodeId && !capability) fail(`${at}: unknown capability ${step.capabilityNodeId}`);
    for (const id of step.evidenceIds) if (!evidence.has(id)) fail(`${at}: unknown evidence ${id}`);
    for (const locator of step.locators) if (!LOCATOR_STRATEGIES.has(locator.strategy)) fail(`${at}: unsupported locator strategy`);
    for (const ref of [step.expectedSourceState, step.expectedTargetState]) {
      if (ref && !states.has(ref.nodeId)) fail(`${at}: unknown state ${ref.nodeId}`);
    }

    if (!step.executable) {
      if (step.executionMethod !== null || step.url !== null || step.locators.length > 0 && step.type !== "EXPLAIN_CAPABILITY") {
        fail(`${at}: non-executable step carries browser instructions`);
      }
      if (step.type === "REQUEST_HUMAN_ASSISTANCE") {
        const escalation = step.escalationId ? escalations.get(step.escalationId) : undefined;
        if (!escalation || escalation.context.stepId !== step.stepId) fail(`${at}: escalation reference is invalid`);
      }
      return;
    }

    // Browser steps: demo-ready, low-risk, read-only capabilities only.
    if (!capability) {
      fail(`${at}: browser step without a capability`);
      return;
    }
    if (capability.readiness !== "READY_FOR_READ_ONLY_DEMO") fail(`${at}: capability is ${capability.readiness}`);
    if (capability.risk !== "low" || !DEMO_ACTIONS.has(capability.action)) fail(`${at}: capability is not a low-risk read-only action`);
    const source = step.expectedSourceState?.nodeId ?? null;
    const target = step.expectedTargetState?.nodeId ?? null;
    if (!target) fail(`${at}: no expected target state`);

    switch (step.type) {
      case "OPEN_START_URL":
        if (step.executionMethod !== "url_navigation" || !sameOrigin(step.url)) fail(`${at}: start URL must be on the product origin`);
        if (target !== graph.startStateNodeId) fail(`${at}: does not open the recorded start state`);
        break;
      case "NAVIGATE": {
        const edge = step.reference.edgeId ? edges.get(step.reference.edgeId) : undefined;
        if (!edge || edge.type !== "NAVIGATES_TO" || edge.properties.executed !== true) fail(`${at}: no executed navigation edge`);
        else if (edge.source !== source) fail(`${at}: navigation edge starts elsewhere`);
        if (step.executionMethod !== "url_navigation") fail(`${at}: navigation must reuse url_navigation`);
        if (!sameOrigin(step.url)) fail(`${at}: navigation leaves the product origin`);
        if (source !== current) fail(`${at}: expected source state is not the current state`);
        break;
      }
      case "SAFE_INTERACTION": {
        const edge = step.reference.edgeId ? edges.get(step.reference.edgeId) : undefined;
        const expected = step.interactionAction === "expand" ? "EXPANDS_TO" : step.interactionAction === "switch_tab" ? "SWITCHES_TO" : null;
        if (!expected || !edge || edge.type !== expected || edge.source !== source || edge.target !== target) fail(`${at}: no matching executed interaction edge`);
        const record = step.reference.interactionId ? interactions.get(step.reference.interactionId) : undefined;
        if (!record || record.properties.decision !== "executed") fail(`${at}: interaction was not executed during discovery`);
        if (step.executionMethod !== "element_click" || step.locators.length === 0) fail(`${at}: interaction needs element_click and locators`);
        if (source !== current) fail(`${at}: expected source state is not the current state`);
        break;
      }
      case "ASSERT_STATE":
        if (target !== current) fail(`${at}: asserts a state the plan has not reached`);
        break;
    }
    if (step.type !== "ASSERT_STATE") current = target;
  });

  const last = workflow.steps[workflow.steps.length - 1];
  if (!last || last.type !== "COMPLETE") fail("The workflow does not end with COMPLETE");
  if (workflow.steps.filter((s) => s.type === "COMPLETE").length !== 1) fail("The workflow has more than one COMPLETE step");
  if (workflow.steps.length > workflow.limits.maxSteps) fail("The workflow exceeds its step limit");
  for (const escalation of workflow.humanAssistance) {
    if (!escalation.context.stepId || !stepIds.has(escalation.context.stepId)) fail(`Escalation ${escalation.escalationId} has no step`);
    if (escalation.capability && !capabilities.has(escalation.capability.nodeId)) fail(`Escalation ${escalation.escalationId} references an unknown capability`);
  }
  for (const objective of workflow.objectives) {
    for (const id of objective.capabilityNodeIds) if (!capabilities.has(id)) fail(`Objective ${objective.objectiveId} references an unknown capability`);
  }
  return { valid: errors.length === 0, errors, checkedSteps: workflow.steps.length };
}

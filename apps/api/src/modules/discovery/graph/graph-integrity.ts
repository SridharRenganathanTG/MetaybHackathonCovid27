import { disqualifyingBlock, type IntegrityReport, type ProductGraph } from "./product-graph.types.js";

/**
 * Deterministic integrity checks of a built product graph. Any error means a
 * builder defect: the graph is not stored (GRAPH_INTEGRITY_FAILED).
 *
 * Evidence ids must resolve to the graph's retained evidence, which the
 * builder takes exclusively from the source session; together this ensures
 * that no reference points outside the session the graph was built from.
 */
export function validateProductGraph(graph: Pick<ProductGraph, "scope" | "sessionId" | "analysisId" | "nodes" | "edges" | "capabilities" | "evidence">): IntegrityReport {
  const errors: string[] = [];
  const checks: IntegrityReport["checks"] = {
    nodes: graph.nodes.length,
    edges: graph.edges.length,
    duplicateNodeIds: 0,
    duplicateEdgeIds: 0,
    danglingEdges: 0,
    unknownEvidence: 0,
    unscopedIds: 0,
    duplicateRelationships: 0,
    capabilitiesWithoutProvider: 0,
    unevidencedNonStructuralEdges: 0,
    conflictingClassifications: 0
  };
  const fail = (key: keyof IntegrityReport["checks"], message: string) => {
    checks[key] += 1;
    if (errors.length < 50) errors.push(message);
  };

  const prefix = `${graph.scope}:`;
  const nodeIds = new Set<string>();
  for (const node of graph.nodes) {
    if (nodeIds.has(node.id)) fail("duplicateNodeIds", `Duplicate node id ${node.id}`);
    nodeIds.add(node.id);
    if (!node.id.startsWith(prefix)) fail("unscopedIds", `Node id ${node.id} is not graph-scoped`);
  }

  const evidence = new Set(graph.evidence.map((e) => e.evidenceId));
  const checkEvidence = (owner: string, ids: readonly string[]) => {
    for (const id of ids) if (!evidence.has(id)) fail("unknownEvidence", `${owner} cites unknown evidence ${id}`);
  };
  for (const node of graph.nodes) checkEvidence(node.id, node.evidenceIds);

  const edgeIds = new Set<string>();
  const relationKeys = new Set<string>();
  for (const edge of graph.edges) {
    if (edgeIds.has(edge.id)) fail("duplicateEdgeIds", `Duplicate edge id ${edge.id}`);
    edgeIds.add(edge.id);
    if (!edge.id.startsWith(prefix)) fail("unscopedIds", `Edge id ${edge.id} is not graph-scoped`);
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) fail("danglingEdges", `Edge ${edge.id} has a missing endpoint`);
    const key = `${edge.type}|${edge.source}|${edge.target}`;
    if (relationKeys.has(key)) fail("duplicateRelationships", `Duplicate relationship ${key}`);
    relationKeys.add(key);
    if (edge.basis !== "structural" && edge.evidenceIds.length === 0) {
      fail("unevidencedNonStructuralEdges", `Edge ${edge.id} (${edge.basis}) has no evidence`);
    }
    checkEvidence(edge.id, edge.evidenceIds);
  }

  const providers = new Map<string, number>();
  for (const edge of graph.edges) if (edge.type === "PROVIDES") providers.set(edge.target, (providers.get(edge.target) ?? 0) + 1);
  for (const capability of graph.capabilities) {
    if (!nodeIds.has(capability.nodeId)) fail("danglingEdges", `Capability ${capability.nodeId} has no node`);
    if ((providers.get(capability.nodeId) ?? 0) !== 1) {
      fail("capabilitiesWithoutProvider", `Capability ${capability.nodeId} must belong to exactly one module or group`);
    }
    for (const id of [...capability.stateNodeIds, ...capability.elementNodeIds, ...capability.pageNodeIds, ...capability.entityNodeIds]) {
      if (!nodeIds.has(id)) fail("danglingEdges", `Capability ${capability.nodeId} references missing node ${id}`);
    }
    for (const candidate of capability.navigation.candidates) {
      for (const step of candidate.steps) {
        if (!nodeIds.has(step.toStateNodeId) || (step.fromStateNodeId && !nodeIds.has(step.fromStateNodeId))) {
          fail("danglingEdges", `Capability ${capability.nodeId} path references a missing state`);
        }
        if (step.element && !nodeIds.has(step.element.nodeId)) fail("danglingEdges", `Capability ${capability.nodeId} path references a missing element`);
        if (step.edgeId !== null && !edgeIds.has(step.edgeId)) fail("danglingEdges", `Capability ${capability.nodeId} path references a missing edge`);
        checkEvidence(capability.nodeId, step.evidenceIds);
      }
    }
    checkEvidence(capability.nodeId, capability.evidenceIds);
    checkEvidence(capability.nodeId, capability.verificationEvidenceIds);

    // Conflicting classifications.
    const conflict = (message: string) => fail("conflictingClassifications", `Capability ${capability.nodeId}: ${message}`);
    if (capability.verificationScope === "BUSINESS_OUTCOME_VERIFIED") conflict("business outcome verification without outcome evidence");
    if (capability.verificationScope !== "NOT_EXECUTED" && capability.verificationEvidenceIds.length === 0) conflict("verification scope without evidence");
    if (capability.demoCandidate !== (capability.readiness === "READY_FOR_READ_ONLY_DEMO")) conflict("demo candidate flag disagrees with readiness");
    if (capability.readiness === "READY_FOR_READ_ONLY_DEMO") {
      if (capability.risk !== "low") conflict("demo-ready but not low risk");
      if (!["view", "navigate"].includes(capability.action)) conflict("demo-ready but not read-only");
      if (!capability.navigation.resolved) conflict("demo-ready without a resolved path");
      if (capability.verificationScope === "NOT_EXECUTED") conflict("demo-ready without executed UI");
      if (capability.lexicalSupport === 0) conflict("demo-ready with an unsupported name");
      // Demo-ready capabilities are read-only (checked above), so only disqualifying blocks conflict.
      if (capability.targetElements.some((e) => disqualifyingBlock(e, true))) conflict("demo-ready although an element was blocked");
    }
  }

  return { valid: errors.length === 0, errors, checks };
}

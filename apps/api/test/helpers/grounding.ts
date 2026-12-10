import assert from "node:assert/strict";

/** Checks that every id in an analysis result exists in the exploration session it came from. */
export function sessionEvidence(exploration: any): { evidence: Set<string>; states: Set<string>; elements: Set<string> } {
  return {
    evidence: new Set<string>([
      ...exploration.evidence.observations.map((o: any) => o.observationId),
      ...exploration.evidence.pageCaptures.map((c: any) => c.observationId),
      ...exploration.interactions.map((i: any) => i.interactionId)
    ]),
    states: new Set(exploration.states.map((s: any) => s.stateId)),
    elements: new Set(exploration.evidence.observations.map((o: any) => o.observationId))
  };
}

export function assertGrounded(analysis: any, exploration: any): void {
  const { evidence, states, elements } = sessionEvidence(exploration);
  const check = (ids: string[], what: string) => {
    for (const id of ids) assert.ok(evidence.has(id), `${what}: evidence ${id} exists in the session`);
  };
  if (analysis.product) check(analysis.product.evidenceIds, "product");
  for (const module of analysis.modules) {
    assert.ok(module.evidenceIds.length > 0, `module ${module.name} has evidence`);
    check(module.evidenceIds, `module ${module.name}`);
    for (const id of module.stateIds) assert.ok(states.has(id));
  }
  const capabilityIds = new Set(analysis.capabilities.map((c: any) => c.capabilityId));
  for (const capability of analysis.capabilities) {
    assert.ok(capability.evidenceIds.length > 0, `capability ${capability.name} has evidence`);
    check(capability.evidenceIds, `capability ${capability.name}`);
    for (const id of capability.stateIds) assert.ok(states.has(id), `state ${id}`);
    for (const id of capability.elementIds) assert.ok(elements.has(id), `element ${id}`);
    assert.equal(capability.status === "verified", capability.verification !== null, `${capability.name}: verified iff verification evidence`);
    if (capability.status === "verified") {
      assert.ok(["view", "navigate"].includes(capability.action), `${capability.name}: only read-only capabilities are verified`);
      check(capability.verification.evidenceIds, `verification of ${capability.name}`);
    }
    if (capability.moduleId) assert.ok(analysis.modules.some((m: any) => m.moduleId === capability.moduleId));
  }
  const entityIds = new Set(analysis.entities.map((e: any) => e.entityId));
  for (const entity of analysis.entities) {
    check(entity.evidenceIds, `entity ${entity.name}`);
    for (const id of entity.capabilityIds) assert.ok(capabilityIds.has(id));
  }
  const nodeIds = new Set([...analysis.modules.map((m: any) => m.moduleId), ...capabilityIds, ...entityIds]);
  for (const relationship of analysis.relationships) {
    assert.ok(nodeIds.has(relationship.sourceId) && nodeIds.has(relationship.targetId), `relationship ${relationship.relationshipId} endpoints exist`);
    assert.ok(["observed", "inferred"].includes(relationship.basis));
    check(relationship.evidenceIds, "relationship");
  }
  for (const reference of analysis.evidence.references) assert.ok(evidence.has(reference.evidenceId));
}

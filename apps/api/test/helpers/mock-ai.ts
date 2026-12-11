import { contentStems } from "../../src/modules/discovery/intelligence/evidence-validator.js";
import { AiProviderError, type AiGenerationRequest, type AiGenerationResult, type AiProvider } from "../../src/modules/discovery/intelligence/ai/ai-provider.js";

/**
 * Deterministic AI providers for automated tests. No network, no model:
 * results are MOCKED and say nothing about real model quality.
 */

export type Behaviour = (request: AiGenerationRequest, call: number) => Promise<string | AiGenerationResult> | string | AiGenerationResult;

export class MockProvider implements AiProvider {
  readonly name = "mock";
  readonly model = "mock-model";
  calls: AiGenerationRequest[] = [];
  inFlight = 0;
  maxInFlight = 0;

  constructor(public behaviour: Behaviour = heuristicAnalyst) {}

  async generateJson(request: AiGenerationRequest): Promise<AiGenerationResult> {
    this.calls.push(request);
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      const output = await this.behaviour(request, this.calls.length);
      if (typeof output !== "string") return output;
      return { content: output, usage: { promptTokens: Math.ceil(request.user.length / 4), completionTokens: Math.ceil(output.length / 4), totalTokens: Math.ceil((request.user.length + output.length) / 4) }, model: this.model, finishReason: "stop" };
    } finally {
      this.inFlight -= 1;
    }
  }

  reset(behaviour: Behaviour = heuristicAnalyst): void {
    this.behaviour = behaviour;
    this.calls = [];
    this.maxInFlight = 0;
  }
}

/** Extracts the untrusted observation JSON from a prompt. */
export function observationsOf(request: AiGenerationRequest): any {
  const match = /<observations>\n([\s\S]*)\n<\/observations>/.exec(request.user);
  if (!match) throw new Error("no observation block");
  return JSON.parse(match[1]!);
}

const words = (value: string) => value.replace(/\s*\(\+\d+ similar\)$/, "");

/**
 * Generic heuristic analyst: derives capabilities only from structure present
 * in the observations it receives (tables, forms, actions, tabs, navigation).
 */
export function heuristicAnalyst(request: AiGenerationRequest): string {
  if (request.purpose === "workflow_plan") return heuristicPlanner(request);
  const data = observationsOf(request);
  if (request.purpose === "synthesis") {
    const modules = (data.navigation[0]?.items ?? [])
      .filter((item: any) => item.to)
      .map((item: any, index: number) => ({
        key: `m${index + 1}`,
        name: item.label,
        description: `Area reached through "${item.label}".`,
        capabilities: data.capabilities.filter((c: any) => c.states.includes(item.to)).map((c: any) => c.id),
        states: [item.to],
        evidence: [item.to]
      }));
    return JSON.stringify({
      product: {
        name: data.application.titles[0] ?? null,
        category: "web application",
        businessPurpose: "Provides the observed business functions.",
        audience: ["operators"],
        evidence: [data.states[0]?.ref].filter(Boolean),
        uncertainties: []
      },
      modules,
      duplicates: [],
      entityDuplicates: [],
      relationships: modules.length > 1 ? [{ source: modules[0].key, target: modules[1].key, type: "RELATED_TO", evidence: [] }] : [],
      uncertainties: ["Heuristic mock analysis."]
    });
  }

  const capabilities: any[] = [];
  const entities: any[] = [];
  let key = 0;
  for (const state of data.states) {
    const subject = state.headings[0]?.replace(/^#+\s*/, "") || state.title;
    for (const table of state.tables) {
      const name = table.label !== "table" ? table.label : subject;
      capabilities.push({ key: `c${++key}`, name: `View ${name}`, description: `Lists ${name}.`, businessPurpose: "Review records.", action: "view", risk: "low", status: "observed", states: [state.ref], elements: [table.ref], evidence: [table.ref], uncertainties: [] });
      entities.push({ name: table.label !== "table" ? table.label : subject, attributes: table.columns, capabilities: [`c${key}`], evidence: [table.ref] });
    }
    for (const form of state.forms) {
      const fields = state.fields.filter((f: any) => f.form === form.ref);
      capabilities.push({ key: `c${++key}`, name: form.label === "form" ? `Submit ${subject}` : form.label, description: "Submits the form.", businessPurpose: "Capture data.", action: "create", risk: "medium", status: "observed", states: [state.ref], elements: [form.ref, ...fields.map((f: any) => f.ref)], evidence: [form.ref], uncertainties: [] });
    }
    for (const action of state.actions.filter((a: any) => a.kind === "action")) {
      const label = words(action.label);
      const lower = label.toLowerCase();
      const type = /delete|remove/.test(lower) ? "delete" : /export|download/.test(lower) ? "export" : "other";
      capabilities.push({ key: `c${++key}`, name: label, description: `Control "${label}".`, businessPurpose: "", action: type, risk: "low", status: "observed", states: [state.ref], elements: [action.ref], evidence: [action.ref], uncertainties: [] });
    }
    for (const tab of state.tabs) {
      capabilities.push({ key: `c${++key}`, name: `View ${tab.label}`, description: `Tab "${tab.label}".`, businessPurpose: "", action: "view", risk: "low", status: "observed", states: [state.ref], elements: [tab.ref], evidence: [tab.ref], uncertainties: [] });
    }
    if (state.tables.length === 0 && state.forms.length === 0 && state.trigger === "navigation") {
      capabilities.push({ key: `c${++key}`, name: `View ${subject}`, description: `Page "${subject}".`, businessPurpose: "", action: "view", risk: "low", status: "observed", states: [state.ref], elements: [], evidence: [state.ref], uncertainties: [] });
    }
  }
  return JSON.stringify({
    states: data.states.map((s: any) => ({ ref: s.ref, purpose: `Shows ${s.title}.` })),
    capabilities,
    entities
  });
}

const PLANNER_NOISE = new Set(
  ["show", "demonstrate", "demo", "see", "how", "work", "application", "product", "support", "can", "your", "does", "manage", "management", "automated", "feature"].map(
    (w) => contentStems(w)[0] ?? w
  )
);
const STATE_CHANGE = /\b(?:create|add|delete|remove|cancel|submit|pay|send|upload|update|edit|generate|generation|register|book)\b/i;
const BUSINESS_QUESTION = /\b(?:pric\w*|cost\w*|integrat\w*|complian\w*|licen\w*|sla)\b/i;

/**
 * Generic mock requirement planner: splits the requirement into parts and
 * matches each part's content words against catalogue names, modules and
 * entities. Deterministic; says nothing about real model quality.
 */
export function heuristicPlanner(request: AiGenerationRequest): string {
  const data = observationsOf(request);
  const parts = String(data.requirement)
    .split(/,|;|\?|\band\b|\./i)
    .map((p) => p.trim())
    .filter((p) => p.length > 2);
  const stemsOf = (value: string) => contentStems(value).filter((s) => !PLANNER_NOISE.has(s));
  const matches = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));
  const order: string[] = [];
  const questions: Array<{ objective: string; question: string }> = [];
  const objectives = parts.map((part, index) => {
    const key = `o${index + 1}`;
    if (BUSINESS_QUESTION.test(part)) questions.push({ objective: key, question: part });
    const wanted = stemsOf(part);
    const capabilities = (data.capabilities as any[])
      .filter((c) => {
        const have = stemsOf([c.name, c.module ?? "", ...(c.entities ?? [])].join(" "));
        return wanted.some((w) => have.some((h) => matches(w, h)));
      })
      .slice(0, 6)
      .map((c) => c.ref);
    for (const ref of capabilities) if (!order.includes(ref)) order.push(ref);
    return { key, text: part, capabilities, requestsStateChange: STATE_CHANGE.test(part), uncertainties: [] };
  });
  return JSON.stringify({ objectives, order, questions, uncertainties: [] });
}

export const fail = (kind: ConstructorParameters<typeof AiProviderError>[0], retryAfterMs?: number) => () => {
  throw new AiProviderError(kind, `mock ${kind}`, retryAfterMs === undefined ? {} : { retryAfterMs });
};

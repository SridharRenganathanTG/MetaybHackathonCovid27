// Server-to-server client for the discovery API (apps/api): the Product Capability Graph and the
// demonstration workflow planner. The graph is the agent's source of product knowledge; workflows are
// planned and validated there, and are validated again here before anything runs.
import { z } from 'zod';

const BASE = (process.env.DISCOVERY_API_URL ?? 'http://localhost:4000').replace(/\/$/, '');
const TIMEOUT_MS = 30_000;

export class DiscoveryApiError extends Error {
	// Node runs this TypeScript directly (type stripping), so no constructor parameter properties.
	readonly status: number;
	readonly code: string;
	constructor(status: number, code: string, message: string) {
		super(message);
		this.status = status;
		this.code = code;
	}
}

const Locator = z.object({ strategy: z.string(), value: z.string(), role: z.string().optional() }).passthrough();
const StateRef = z.object({
	nodeId: z.string(),
	path: z.string(),
	title: z.string(),
	headings: z.array(z.string()).default([]),
	elements: z.array(z.object({ role: z.string(), name: z.string() })).default([]),
});
export const STEP_TYPES = ['OPEN_START_URL', 'NAVIGATE', 'SAFE_INTERACTION', 'ASSERT_STATE', 'EXPLAIN_CAPABILITY', 'REQUEST_HUMAN_ASSISTANCE', 'COMPLETE'] as const;
export const WorkflowStep = z.object({
	stepId: z.string(),
	sequence: z.number().int(),
	type: z.enum(STEP_TYPES),
	executable: z.boolean(),
	capabilityNodeId: z.string().nullable(),
	capabilityName: z.string().nullable(),
	expectedTargetState: StateRef.nullable(),
	executionMethod: z.enum(['url_navigation', 'element_click']).nullable(),
	url: z.string().nullable(),
	element: z.object({ label: z.string(), elementType: z.string().optional() }).passthrough().nullable(),
	locators: z.array(Locator),
	risk: z.string().nullable().optional(),
	timeoutMs: z.number().int().min(0),
	failurePolicy: z.object({ onFailure: z.enum(['RETRY_THEN_RESET', 'SKIP_CAPABILITY', 'ABORT', 'CONTINUE']), maxRetries: z.number().int().min(0).max(3) }),
	narration: z.object({ name: z.string(), description: z.string(), businessPurpose: z.string() }).passthrough().optional(),
	escalationId: z.string().optional(),
});
export type WorkflowStep = z.infer<typeof WorkflowStep>;

const Assistance = z.object({
	escalationId: z.string(),
	objective: z.string().nullable(),
	capability: z.object({ name: z.string(), readiness: z.string() }).passthrough().nullable(),
	reason: z.string(),
	explanation: z.string(),
	question: z.string().nullable(),
	suggestedExpertise: z.string(),
});
export type Assistance = z.infer<typeof Assistance>;

export const Workflow = z.object({
	workflowId: z.string(),
	graphId: z.string(),
	requirement: z.string(),
	objectives: z.array(z.object({ text: z.string(), coverage: z.string() }).passthrough()),
	coverage: z.record(z.string(), z.number()),
	steps: z.array(WorkflowStep).min(1),
	humanAssistance: z.array(Assistance),
	estimatedDurationMs: z.number(),
	validation: z.object({ valid: z.boolean(), errors: z.array(z.string()) }),
});
export type Workflow = z.infer<typeof Workflow>;

export const GraphView = z.object({
	graphId: z.string(),
	expiresAt: z.string(),
	product: z.object({
		displayName: z.string(),
		name: z.string().nullable(),
		category: z.string().nullable(),
		businessPurpose: z.string().nullable(),
		audience: z.array(z.string()),
		origin: z.string(),
		entryPath: z.string(),
	}),
	nodes: z.array(z.object({ type: z.string(), properties: z.record(z.string(), z.unknown()) }).passthrough()),
});
export type GraphView = z.infer<typeof GraphView>;

export const CapabilitySummary = z.object({
	capabilityId: z.string(),
	name: z.string(),
	description: z.string(),
	businessPurpose: z.string(),
	action: z.string(),
	risk: z.string(),
	moduleName: z.string(),
	readiness: z.string(),
	readinessReasons: z.array(z.string()),
	verificationScope: z.string(),
	demoCandidate: z.boolean(),
}).passthrough();
export type CapabilitySummary = z.infer<typeof CapabilitySummary>;

async function call<T>(schema: z.ZodType<T>, method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
	const key = process.env.DISCOVERY_API_KEY;
	if (!key) throw new DiscoveryApiError(0, 'NOT_CONFIGURED', 'DISCOVERY_API_KEY is not set, so the product graph is unavailable.');
	const timeout = AbortSignal.timeout(TIMEOUT_MS);
	const res = await fetch(`${BASE}/api/v1/discovery${path}`, {
		method,
		headers: { 'x-api-key': key, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
		body: body === undefined ? undefined : JSON.stringify(body),
		signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
	});
	const json = (await res.json().catch(() => null)) as { success?: boolean; data?: unknown; error?: { code?: string; message?: string } } | null;
	if (!res.ok || !json?.success) {
		throw new DiscoveryApiError(res.status, json?.error?.code ?? `HTTP_${res.status}`, json?.error?.message ?? `The discovery API answered HTTP ${res.status}.`);
	}
	const parsed = schema.safeParse(json.data);
	if (!parsed.success) throw new DiscoveryApiError(502, 'CONTRACT_MISMATCH', `Unexpected discovery API response: ${z.prettifyError(parsed.error).slice(0, 300)}`);
	return parsed.data;
}

const uuid = z.uuid();
const graphPath = (graphId: string) => {
	if (!uuid.safeParse(graphId).success) throw new DiscoveryApiError(400, 'INVALID_GRAPH_ID', 'graphId must be a product graph id');
	return `/graph/${graphId}`;
};

/** Phase 8: proxy credential for a graph whose host was authorised for its preparation session; null when configured. */
export const EgressCredentialResponse = z.object({
	credential: z.object({ username: z.uuid(), password: z.string().min(16).max(200), expiresAt: z.string() }).nullable(),
	host: z.string().optional(),
});
export type EgressCredentialResponse = z.infer<typeof EgressCredentialResponse>;

/** The demo account a product prepared behind a login signs in with; null when it needs none. Never logged. */
export const SignInCredentialResponse = z.object({
	credential: z.object({ username: z.string().min(1).max(200), password: z.string().min(1).max(200), loginUrl: z.url() }).nullable(),
});

export const discovery = {
	graph: (graphId: string) => call(GraphView, 'GET', graphPath(graphId)),
	egressCredential: (graphId: string) => call(EgressCredentialResponse, 'POST', `${graphPath(graphId)}/egress-credential`, {}),
	signInCredential: (graphId: string) => call(SignInCredentialResponse, 'POST', `${graphPath(graphId)}/sign-in-credential`, {}),
	revokeEgressCredential: (grantId: string) => {
		if (!uuid.safeParse(grantId).success) throw new DiscoveryApiError(400, 'INVALID_GRANT_ID', 'grantId must be a credential id');
		return call(z.object({ revoked: z.boolean() }), 'DELETE', `/egress-credential/${grantId}`);
	},
	capabilities: (graphId: string) =>
		call(z.union([z.array(CapabilitySummary), z.object({ capabilities: z.array(CapabilitySummary) }).passthrough()]), 'GET', `${graphPath(graphId)}/capabilities`)
			.then((r) => (Array.isArray(r) ? r : r.capabilities)),
	plan: (graphId: string, requirement: string, signal?: AbortSignal) => call(Workflow, 'POST', `${graphPath(graphId)}/workflows`, { requirement }, signal),
};

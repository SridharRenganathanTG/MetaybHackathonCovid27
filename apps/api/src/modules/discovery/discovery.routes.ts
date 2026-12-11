import { Router } from "express";
import { z, type ZodError } from "zod";
import { clientIdentity, createApiKeyGuard, createExplorationGate, createRateLimitGate } from "./discovery.access.js";
import type { AccessConfig } from "./discovery.config.js";
import { DiscoveryError, isDiscoveryError, toErrorResponseBody } from "./discovery.errors.js";
import type { PrepareService } from "./prepare/prepare.service.js";
import type { SignInVault } from "./auth/sign-in-vault.js";
import { discoveryRequestSchema } from "./discovery.schemas.js";
import type { DiscoveryService } from "./discovery.service.js";
import { explorationRequestSchema } from "./exploration/exploration.schemas.js";
import type { ExplorationService } from "./exploration/exploration.service.js";
import type { AnalysisService } from "./intelligence/analysis.service.js";
import type { GraphService } from "./graph/graph.service.js";
import type { WorkflowService } from "./workflow/workflow.service.js";
import type { SessionAuthorisationStore } from "./security/session-authorisation.js";
import { DEMO_READINESS, VERIFICATION_SCOPES } from "./graph/product-graph.types.js";
import { RISK_LEVELS } from "./intelligence/semantic.schemas.js";

function invalidRequest(error: ZodError): DiscoveryError {
  return new DiscoveryError("INVALID_REQUEST", {
    details: {
      issues: error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
    }
  });
}

/**
 * Analysis accepts only a reference to a server-owned exploration session:
 * evidence supplied by clients is never trusted.
 */
export const analysisRequestSchema = z
  .object({
    sessionId: z.uuid({ error: "sessionId must be a discovery session id" }),
    options: z.object({ maxRequests: z.number().int().min(2).max(100).optional() }).strict().optional()
  })
  .strict();

const hasControlCharacters = (value: string) => [...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);

/** Graph creation references server-owned results only; the display name is the sole free-form input. */
export const graphRequestSchema = z
  .object({
    sessionId: z.uuid({ error: "sessionId must be a discovery session id" }),
    analysisId: z.uuid({ error: "analysisId must be an analysis id" }),
    displayName: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .refine((v) => !hasControlCharacters(v), "displayName must not contain control characters")
      .optional()
  })
  .strict();

const graphIdSchema = z.uuid({ error: "graphId must be a product graph id" });
const capabilityIdSchema = z.string().regex(/^[A-Za-z0-9_:.-]{1,200}$/, "capabilityId is invalid");
const single = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (Array.isArray(v) ? v[0] : v), schema.optional());

export const capabilityFilterSchema = z
  .object({
    module: single(z.string().min(1).max(200)),
    risk: single(z.enum(RISK_LEVELS)),
    verificationScope: single(z.enum(VERIFICATION_SCOPES)),
    readiness: single(z.enum(DEMO_READINESS))
  })
  .strict();

/** Only the requirement text is accepted; plans and steps are always generated server-side. */
export const workflowRequestSchema = z
  .object({
    requirement: z
      .string()
      .trim()
      .min(3)
      .max(1000)
      .refine((v) => ![...v].some((c) => (c.charCodeAt(0) < 32 && c !== "\n" && c !== "\t") || c.charCodeAt(0) === 127), "requirement must not contain control characters")
  })
  .strict();

const workflowIdSchema = z.uuid({ error: "workflowId must be a workflow id" });

const projectionQuerySchema = z.object({ level: single(z.enum(["business", "technical"])) }).strict();

/** Preparation takes the same URL and budget options as exploration, plus an optional display name. */
export const prepareRequestSchema = explorationRequestSchema.extend({
  displayName: graphRequestSchema.shape.displayName,
  /** A demo account for a product behind a login (sample data only). Kept in memory with the graph, never stored. */
  signIn: z
    .object({ username: z.string().min(1).max(200), password: z.string().min(1).max(200) })
    .strict()
    .optional()
});

/**
 * POST /api/v1/discovery          { "url": "https://..." }                (Phase 1, single page)
 * POST /api/v1/discovery/explore  { "url": "https://...", "options": {} } (Phase 2, multi-page)
 * POST /api/v1/discovery/analyze  { "sessionId": "<explore session id>" } (Phase 3, semantic analysis)
 * POST /api/v1/discovery/graph    { "sessionId", "analysisId", "displayName"? } (Phase 4, product graph)
 * GET  /api/v1/discovery/graph/:graphId[/capabilities[/:capabilityId]] | /projection?level=business|technical
 * POST /api/v1/discovery/graph/:graphId/workflows  { "requirement": "..." } (Phase 5, demonstration plan)
 * GET  /api/v1/discovery/graph/:graphId/workflows/:workflowId
 * POST /api/v1/discovery/prepare  { "url", "options"?, "displayName"? }  (Phase 6: explore + analyze + graph in one call;
 *      ?stream=1 answers with newline-delimited JSON progress events, then {type:"done",data} or {type:"error",error})
 * 200 -> { success: true, data }
 * 4xx/5xx -> { success: false, error: { code, message, details? }, sessionId?, durationMs? }
 */
export function createDiscoveryRouter(
  service: DiscoveryService,
  explorationService: ExplorationService,
  access: AccessConfig,
  analysis?: { service: AnalysisService; requestsPerMinute: number },
  graph?: { service: GraphService; createPerMinute: number; readPerMinute: number },
  workflows?: { service: WorkflowService; createPerMinute: number },
  prepare?: { service: PrepareService; signIns?: SignInVault },
  egress?: { graphs: GraphService; authorisations: SessionAuthorisationStore }
): Router {
  const router = Router();
  router.use(createApiKeyGuard(access));

  if (prepare) {
    // Same gate as /explore (rate limit, disabled in production without API keys); each stage then applies
    // its own budgets, AI limits and owner checks.
    router.post("/prepare", createExplorationGate(access), async (req, res) => {
      const parsed = prepareRequestSchema.safeParse(req.body);
      if (!parsed.success) throw invalidRequest(parsed.error);
      const controller = new AbortController();
      res.on("close", () => {
        if (!res.writableFinished) controller.abort();
      });
      const owner = clientIdentity(req);
      const options = {
        exploration: parsed.data.options,
        displayName: parsed.data.displayName,
        ...(parsed.data.signIn ? { signIn: parsed.data.signIn } : {})
      };

      if (req.query.stream === undefined) {
        const data = await prepare.service.prepare(parsed.data.url, owner, options, controller.signal);
        res.status(200).json({ success: true, data });
        return;
      }

      res.status(200).type("application/x-ndjson");
      const send = (event: object) => res.write(`${JSON.stringify(event)}\n`);
      try {
        const data = await prepare.service.prepare(parsed.data.url, owner, options, controller.signal, send);
        send({ type: "done", data });
      } catch (error) {
        // Headers are already sent, so the error travels in the stream with the usual envelope.
        const known = isDiscoveryError(error) ? error : new DiscoveryError("INTERNAL_ERROR", { cause: error });
        if (!isDiscoveryError(error)) console.error(`[api] prepare stream failed: ${error instanceof Error ? error.message.split("\n")[0] : "unknown"}`);
        send({ type: "error", ...toErrorResponseBody(known) });
      }
      res.end();
    });
  }

  router.post("/", async (req, res) => {
    const parsed = discoveryRequestSchema.safeParse(req.body);
    if (!parsed.success) throw invalidRequest(parsed.error);
    const data = await service.discover(parsed.data.url);
    res.status(200).json({ success: true, data });
  });

  router.post("/explore", createExplorationGate(access), async (req, res) => {
    const parsed = explorationRequestSchema.safeParse(req.body);
    if (!parsed.success) throw invalidRequest(parsed.error);

    // Stop exploring (and release the browser) if the client goes away.
    const controller = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) controller.abort();
    });
    const data = await explorationService.explore(parsed.data.url, parsed.data.options, controller.signal, clientIdentity(req));
    res.status(200).json({ success: true, data });
  });

  if (analysis) {
    router.post(
      "/analyze",
      createRateLimitGate(access, analysis.requestsPerMinute, "Too many analysis requests. Retry later."),
      async (req, res) => {
        const parsed = analysisRequestSchema.safeParse(req.body);
        if (!parsed.success) throw invalidRequest(parsed.error);
        const controller = new AbortController();
        res.on("close", () => {
          if (!res.writableFinished) controller.abort();
        });
        const data = await analysis.service.analyze(
          parsed.data.sessionId,
          clientIdentity(req),
          parsed.data.options ?? {},
          controller.signal
        );
        res.status(200).json({ success: true, data });
      }
    );
  }

  if (graph) {
    const readGate = createRateLimitGate(access, graph.readPerMinute, "Too many product graph requests. Retry later.");
    const parseGraphId = (value: unknown) => {
      const parsed = graphIdSchema.safeParse(value);
      if (!parsed.success) throw invalidRequest(parsed.error);
      return parsed.data;
    };

    router.post("/graph", createRateLimitGate(access, graph.createPerMinute, "Too many graph requests. Retry later."), (req, res) => {
      const parsed = graphRequestSchema.safeParse(req.body);
      if (!parsed.success) throw invalidRequest(parsed.error);
      res.status(201).json({ success: true, data: graph.service.create(clientIdentity(req), parsed.data) });
    });

    router.get("/graph/:graphId", readGate, (req, res) => {
      res.status(200).json({ success: true, data: graph.service.get(parseGraphId(req.params.graphId), clientIdentity(req)) });
    });

    router.get("/graph/:graphId/projection", readGate, (req, res) => {
      const graphId = parseGraphId(req.params.graphId);
      const query = projectionQuerySchema.safeParse(req.query);
      if (!query.success) throw invalidRequest(query.error);
      res.status(200).json({ success: true, data: graph.service.projection(graphId, clientIdentity(req), query.data.level ?? "business") });
    });

    router.get("/graph/:graphId/capabilities", readGate, (req, res) => {
      const graphId = parseGraphId(req.params.graphId);
      const filters = capabilityFilterSchema.safeParse(req.query);
      if (!filters.success) throw invalidRequest(filters.error);
      const clean = Object.fromEntries(Object.entries(filters.data).filter(([, v]) => v !== undefined));
      res.status(200).json({ success: true, data: graph.service.capabilities(graphId, clientIdentity(req), clean) });
    });

    router.get("/graph/:graphId/capabilities/:capabilityId", readGate, (req, res) => {
      const graphId = parseGraphId(req.params.graphId);
      const capabilityId = capabilityIdSchema.safeParse(req.params.capabilityId);
      if (!capabilityId.success) throw invalidRequest(capabilityId.error);
      res.status(200).json({ success: true, data: graph.service.capability(graphId, clientIdentity(req), capabilityId.data) });
    });

    if (workflows) {
      router.post(
        "/graph/:graphId/workflows",
        createRateLimitGate(access, workflows.createPerMinute, "Too many workflow requests. Retry later."),
        async (req, res) => {
          const graphId = parseGraphId(req.params.graphId);
          const parsed = workflowRequestSchema.safeParse(req.body);
          if (!parsed.success) throw invalidRequest(parsed.error);
          const controller = new AbortController();
          res.on("close", () => {
            if (!res.writableFinished) controller.abort();
          });
          const data = await workflows.service.create(graphId, clientIdentity(req), parsed.data.requirement, controller.signal);
          res.status(201).json({ success: true, data });
        }
      );

      router.get("/graph/:graphId/workflows/:workflowId", readGate, (req, res) => {
        const graphId = parseGraphId(req.params.graphId);
        const workflowId = workflowIdSchema.safeParse(req.params.workflowId);
        if (!workflowId.success) throw invalidRequest(workflowId.error);
        res.status(200).json({ success: true, data: workflows.service.get(graphId, workflowId.data, clientIdentity(req)) });
      });
    }

    if (egress) {
      // Phase 8: a demonstration credential for the egress proxy, for a graph whose host was authorised for
      // the owner's preparation session. { credential: null } when the host is configured (none needed).
      router.post("/graph/:graphId/egress-credential", readGate, (req, res) => {
        const graphId = parseGraphId(req.params.graphId);
        const owner = clientIdentity(req);
        const loaded = egress.graphs.load(graphId, owner); // GRAPH_NOT_FOUND for other owners
        const issued = egress.authorisations.issueDemo(graphId, owner, loaded.product.origin);
        res.status(200).json({
          success: true,
          data: issued
            ? {
                credential: { ...issued.credentials, expiresAt: new Date(issued.grant.expiresAt).toISOString() },
                host: issued.grant.host
              }
            : { credential: null }
        });
      });

      if (prepare?.signIns) {
        const signIns = prepare.signIns;
        // The demo account a prepared product signs in with, for the live demo's own sign-in (owner only).
        router.post("/graph/:graphId/sign-in-credential", readGate, (req, res) => {
          const graphId = parseGraphId(req.params.graphId);
          const owner = clientIdentity(req);
          egress.graphs.load(graphId, owner); // GRAPH_NOT_FOUND for other owners
          res.setHeader("cache-control", "no-store");
          res.status(200).json({ success: true, data: { credential: signIns.get(graphId, owner) } });
        });
      }

      router.delete("/egress-credential/:grantId", readGate, (req, res) => {
        const grantId = z.uuid().safeParse(req.params.grantId);
        if (!grantId.success) throw invalidRequest(grantId.error);
        res.status(200).json({ success: true, data: { revoked: egress.authorisations.revoke(grantId.data, clientIdentity(req)) } });
      });
    }
  }

  return router;
}

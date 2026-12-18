/**
 * The api's Fastify application. U2 replaces U1's hook chain with the request pipeline and route
 * classes (security design, W3): health and metrics outside it; Better Auth's routes as
 * organisation-public; /v1 and /mcp signed in; sign-up at the bare address; the operator API at
 * the operator address; the worker's lookups on the internal address.
 */
import { randomUUID } from 'node:crypto';
import Fastify, {
  LogController,
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify';
import type { Auth } from '@ce/db/auth';
import {
  createAiGateway,
  createModelSettings,
  registerAiGatewayRoutes,
  type GatewayDeps,
} from './ai-gateway/index.ts';
import {
  createImpactAssessment,
  createRiskSettings,
  registerImpactAssessmentRoutes,
  type ImpactAssessment,
} from './impact-assessment/index.ts';
import { createSimulation, registerSimulationRoutes } from './simulation/index.ts';
import { createKnowledgeQuery, registerQueryRoutes } from './query/index.ts';
import { limitAnswer } from './query/limit.ts';
import { registerProposalRoutes } from './proposals/index.ts';
import type { Principal } from './access/principal.ts';
import { enforceRouteClasses, pipelineHook, TRUSTED_PROXIES } from './access/pipeline.ts';
import { createAlerts, type Alerts } from './alerts.ts';
import { authRequest } from './auth.ts';
import type { Db } from './db/pool.ts';
import type { ServiceDeps } from './deps.ts';
import {
  createAttention,
  createConfirmations,
  registerFreshnessRoutes,
} from './freshness/index.ts';
import { createInbox, createNotify, registerNotificationRoutes } from './notifications/index.ts';
import {
  registerIngestionInternalRoutes,
  registerIngestionRoutes,
  type Ingestion,
} from './ingestion/index.ts';
import { ProblemError, problemBody, type FieldError } from './domain/errors.ts';
import { createKnowledge, type Knowledge } from './domain/knowledge.ts';
import { registerHealth } from './health.ts';
import type { AccessConfig } from './hooks/access.ts';
import { bindKnowledgeGraphMetrics } from './knowledge-graph/index.ts';
import { handleMcpRequest } from './mcp/server.ts';
import { createApiMetrics, type ApiMetrics } from './metrics.ts';
import { documentedPath } from './openapi.ts';
import { hitLimit, LIMITS, peekLimit } from './access/rate-limits.ts';
import type { Organisation } from './repo/organisations.ts';
import { registerOperatorRoutes } from './routes/operator.ts';
import { registerU2Routes } from './routes/u2.ts';
import { createChatObservations } from './chat/observations.ts';
import { createPlatformChecker, type PlatformChecker } from './chat/platform-check.ts';
import { registerChatRoutes } from './chat/routes.ts';
import { parseKeyring, type Keyring } from '@ce/db/ai-key-seal';
import { randomBytes } from 'node:crypto';
import { registerV1Routes } from './routes/v1.ts';
import type { OperatorAuth } from './tenancy/index.ts';
import { createU2Operations, type U2Operations } from './u2-operations.ts';
import { registerWebAdminRoutes } from './web-admin/routes.ts';
import {
  createWebAdmin,
  type DeadLetterJobs,
  type LogoStore,
  type WebAdmin,
} from './web-admin/services.ts';
import {
  createExtraction,
  createExtractionMetrics,
  registerExtractionInternalRoutes,
  registerExtractionSettingsRoutes,
  type Extraction,
} from './extraction/index.ts';
import { expectedOrigin } from './access/origin.ts';
import { sendWebResponse, toWebRequest } from './web-request.ts';

declare module 'fastify' {
  interface FastifyRequest {
    organisation?: Organisation;
    principal?: Principal;
  }
  interface FastifyInstance {
    /** `METHOD /path` of every route, with documented `{param}` paths (OpenAPI check). */
    registeredRoutes: string[];
    alerts: Alerts;
    assessImpact: ImpactAssessment['assess'];
    /** U9: the backlog-check runner in main.ts uses this same service. */
    extraction: Extraction;
  }
}

export interface AppDeps {
  db: Db;
  auth: Auth;
  config: AccessConfig;
  metrics?: ApiMetrics;
  /** Where JSON log lines go (stdout by default). */
  logStream?: { write(line: string): void };
  /** U2: services, the operator instance and the system credentials. */
  u2?: {
    services: ServiceDeps;
    operatorAuth?: OperatorAuth;
    operatorAddress?: string;
    systemTokens: { worker?: string; chatbot?: string };
    authSecret?: string;
  };
  /** U16: how chat app keys are checked with Slack and Microsoft (main.ts sets the real addresses). */
  chat?: { checker?: PlatformChecker; keyring?: Keyring };
  /** U4: the encryption keys (always set by main.ts) and test-only seams. */
  ai?: Partial<Pick<GatewayDeps, 'keyring' | 'resolve' | 'providerBaseURL' | 'ca'>>;
  /** U8: ingestion (main.ts builds it with the object store and the connector registry). */
  ingestion?: Ingestion;
  /**
   * U19: the job queue's dead-letter operations, and where logos are kept (ingestion's object
   * store when not given). Without them those routes answer 503.
   */
  webAdmin?: { jobs?: DeadLetterJobs; logoStore?: LogoStore };
}

/** What route and tool modules receive: never a raw database handle (R-02, C7). */
export interface RouteContext {
  knowledge: Knowledge;
  u2: U2Operations;
  /** U19: the web app's change and admin operations (CC8, CC9 extend U2's routes). */
  webAdmin: WebAdmin;
  metrics: ApiMetrics;
  logError(error: unknown): void;
}

const REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;

function sendProblem(reply: FastifyReply, error: ProblemError) {
  reply.request.problemCode = error.code;
  if (error.retryAfter) reply.header('retry-after', String(error.retryAfter));
  return reply
    .code(error.status)
    .type('application/problem+json')
    .send(problemBody(error, reply.request.id));
}

/** Field names from Fastify's schema errors: `/changes/title` gives `changes.title`. */
function validationErrors(error: FastifyError): FieldError[] {
  return (error.validation ?? []).map((v) => {
    const path = v.instancePath.replace(/^\//, '').replace(/\//g, '.');
    const missing = (v.params as { missingProperty?: string }).missingProperty;
    return {
      field: [path, missing].filter(Boolean).join('.') || (error.validationContext ?? 'request'),
      message: v.message ?? 'Not valid.',
    };
  });
}

/** U1 callers (tests, the walking skeleton) pass no U2 services: a self-hosted install, no queue. */
function defaultServices(deps: AppDeps): ServiceDeps {
  const queue = { enqueue: async () => Promise.reject(new Error('no job queue configured')) };
  return {
    db: deps.db,
    sys: deps.db,
    auth: deps.auth,
    queue,
    notify: createNotify({ queue }),
    install: { installMode: 'self-hosted' },
    now: () => new Date(),
  };
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const services = deps.u2?.services ?? defaultServices(deps);
  // U7: main.ts passes metrics built with the system role (the overdue gauge).
  const metrics = deps.metrics ?? createApiMetrics();
  bindKnowledgeGraphMetrics(metrics);
  const app = Fastify({
    logger: {
      level: 'info',
      ...(deps.logStream ? { stream: deps.logStream } : {}),
      // Never log credentials (NFR6.1); bodies and query strings are never logged at all.
      redact: ['req.headers.authorization', 'req.headers.cookie'],
    },
    // Fastify's own per-request lines are off; the onResponse hook writes the one line we want.
    logController: new LogController({ disableRequestLogging: true }),
    genReqId: (req) => {
      const given = req.headers['x-request-id'];
      return typeof given === 'string' && REQUEST_ID.test(given) ? given : randomUUID();
    },
    ajv: { customOptions: { allErrors: true } },
    // Step 1 (review R-05): forwarded-for only from the private network.
    trustProxy: TRUSTED_PROXIES,
  });

  const logError = (error: unknown) => {
    // Code and stack frames only: an error message can quote the input (NFR6.1).
    const e = error as { code?: string; name?: string; stack?: string };
    app.log.error(
      { errCode: e.code, errName: e.name, stack: e.stack?.split('\n').slice(1).join('\n') },
      'request failed',
    );
  };
  const u2 = createU2Operations(services, {
    baseDomain: deps.config.baseDomain,
    publicPort: deps.config.publicPort,
    authSecret: deps.u2?.authSecret ?? '',
  });
  const logoStore = deps.webAdmin?.logoStore ?? deps.ingestion?.core.store;
  const ctx: RouteContext = {
    knowledge: createKnowledge(deps.db, deps.u2 ? services.queue : undefined),
    u2,
    webAdmin: createWebAdmin({
      services,
      baseDomain: deps.config.baseDomain,
      ...(deps.webAdmin?.jobs ? { jobs: deps.webAdmin.jobs } : {}),
      ...(logoStore ? { store: logoStore } : {}),
      log: ({ msg, ...line }) => app.log.warn(line, String(msg)),
    }),
    metrics,
    logError,
  };

  app.decorate('registeredRoutes', [] as string[]);
  app.decorate('alerts', createAlerts(metrics));
  app.addHook('onRoute', (route) => {
    for (const method of ([] as string[]).concat(route.method))
      app.registeredRoutes.push(`${method} ${documentedPath(route.url ?? route.path)}`);
  });
  enforceRouteClasses(app);

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });
  app.addHook(
    'onRequest',
    pipelineHook({
      services,
      auth: deps.auth,
      operatorAuth: deps.u2?.operatorAuth,
      baseDomain: deps.config.baseDomain,
      publicPort: deps.config.publicPort,
      operatorAddress: deps.u2?.operatorAddress,
      systemTokens: deps.u2?.systemTokens ?? {},
      metrics,
    }),
  );
  // One line and one sample per completed request (NFR13.2, NFR2.1); refusals carry their code
  // and ids only (NFR13.5).
  app.addHook('onResponse', async (request, reply) => {
    const route = request.routeOptions.url ?? 'unmatched';
    const labels = { method: request.method, route, status: String(reply.statusCode) };
    metrics.httpRequests.inc(labels);
    metrics.httpDuration.observe(labels, reply.elapsedTime / 1000);
    request.log.info(
      {
        org: request.organisation?.organisationId,
        principal: request.principal?.id ?? request.operatorId,
        method: request.method,
        route,
        status: reply.statusCode,
        ...(request.problemCode ? { code: request.problemCode } : {}),
        ms: Math.round(reply.elapsedTime),
      },
      'request',
    );
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof ProblemError) return sendProblem(reply, error);
    if (error.validation)
      return sendProblem(reply, new ProblemError('validation-failed', validationErrors(error)));
    // U5 (C1 additive): a body over the route's limit is 413, not a field fault.
    if (error.statusCode === 413) return sendProblem(reply, new ProblemError('payload-too-large'));
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      // Malformed JSON or wrong content type: the request itself is not valid.
      return sendProblem(
        reply,
        new ProblemError('validation-failed', [
          { field: 'body', message: 'Not a valid request body.' },
        ]),
      );
    }
    logError(error);
    return sendProblem(reply, new ProblemError('internal'));
  });
  app.setNotFoundHandler((_request, reply) => sendProblem(reply, new ProblemError('not-found')));

  registerHealth(app, { db: deps.db, registry: metrics.registry });
  app.get('/alerts', { config: { routeClass: 'health' } }, async (_request, reply) =>
    reply.type('text/plain').send(await app.alerts.report()),
  );

  // Better Auth's own routes (organisation-public). Password sign-in goes through U2's limits.
  app.route({
    method: ['GET', 'POST'],
    url: '/api/auth/*',
    config: { routeClass: 'org-public' },
    handler: async (request, reply) => {
      const organisationId = request.organisation?.organisationId ?? '';
      if (request.method === 'POST' && request.url.split('?')[0] === '/api/auth/sign-in/email') {
        const body = (request.body ?? {}) as { email?: unknown; password?: unknown };
        const started = performance.now();
        const res = await u2.signInWithPassword({
          organisationId,
          email: typeof body.email === 'string' ? body.email : '',
          password: typeof body.password === 'string' ? body.password : '',
          ip: request.ip,
          headers: toWebRequest(request).headers,
        });
        const outcome = res.ok ? 'ok' : res.status === 429 ? 'locked' : 'refused';
        metrics.signins.inc({ method: 'password', outcome });
        metrics.passwordSignin.observe({ outcome }, (performance.now() - started) / 1000);
        if (res.status === 429) metrics.rateLimited.inc({ limit: 'password_account' });
        if (!res.ok) request.problemCode = res.status === 429 ? 'rate-limited' : 'unauthenticated';
        return sendWebResponse(reply, res);
      }
      return sendWebResponse(
        reply,
        await authRequest.run({ organisationId }, () => deps.auth.handler(toWebRequest(request))),
      );
    },
  });

  registerV1Routes(app, ctx);
  registerU2Routes(app, ctx);
  // U16: chat apps (Admin) and the chatbot's internal routes. Without a keyring (tests that build the
  // app bare) an ephemeral one is used; main.ts always passes the install's keys.
  registerChatRoutes(app, {
    services,
    keyring:
      deps.chat?.keyring ??
      deps.ai?.keyring ??
      parseKeyring(`1:${randomBytes(32).toString('base64')}`),
    checker:
      deps.chat?.checker ??
      createPlatformChecker({
        slackApiUrl: process.env.SLACK_API_URL ?? 'https://slack.com/api',
        microsoftLoginUrl: process.env.MICROSOFT_LOGIN_URL ?? 'https://login.microsoftonline.com',
      }),
    observations: createChatObservations(metrics),
    site: { baseDomain: deps.config.baseDomain, publicPort: deps.config.publicPort },
  });
  // U19: dead letters, the owner directory, ownership, invitations, the logo and sign-up checks.
  registerWebAdminRoutes(app, ctx.webAdmin);

  // U4: the AI gateway's settings routes and the worker's internal model route.
  const aiDeps: GatewayDeps = {
    db: deps.db,
    installMode: services.install.installMode,
    registry: metrics.registry,
    log: ({ msg, ...line }) => app.log.info(line, String(msg)),
    ...deps.ai,
  };
  const gateway = createAiGateway(aiDeps);
  registerAiGatewayRoutes(app, { gateway, settings: createModelSettings(aiDeps, gateway) });

  // U5: the live assessment preview and the Admin's risk settings.
  const assessment = createImpactAssessment({
    db: deps.db,
    gateway,
    registry: metrics.registry,
    log: ({ msg, ...line }) => app.log.info(line, String(msg)),
  });
  // U6: the `proposal.reassess` runner in main.ts assesses with this same service.
  app.decorate('assessImpact', assessment.assess);
  registerImpactAssessmentRoutes(app, {
    db: deps.db,
    assessment,
    riskSettings: createRiskSettings({ db: deps.db, now: services.now }),
  });

  // U6: the reviews inbox, resubmission, withdrawal, support, drafts and gap requests.
  registerProposalRoutes(app, {
    db: deps.db,
    knowledge: ctx.knowledge,
    metrics,
    ...(deps.u2 ? { queue: services.queue } : {}),
  });

  // U17: sandboxes, scenario walkthroughs and their conversion to proposals.
  registerSimulationRoutes(app, {
    db: deps.db,
    simulation: createSimulation({
      db: deps.db,
      gateway,
      assessment,
      registry: metrics.registry,
      now: services.now,
      log: ({ msg, ...line }) => app.log.info(line, String(msg)),
    }),
  });

  // U14: labelled search, answers, Ask conversations, life summaries and the Ask settings.
  const knowledgeQuery = createKnowledgeQuery({
    db: deps.db,
    gateway,
    assess: (request, deadlineMs) =>
      createImpactAssessment({
        db: deps.db,
        gateway,
        registry: metrics.registry,
        deadlineMs,
        log: ({ msg, ...line }) => app.log.info(line, String(msg)),
      }).assess(request),
    registry: metrics.registry,
    now: services.now,
    log: ({ msg, ...line }) => app.log.info(line, String(msg)),
  });
  const itemUrlOf = (request: FastifyRequest) => {
    const origin = expectedOrigin({ address: request.organisation?.address ?? '', ...deps.config });
    return (id: string) => `${origin}/#/items/${id}`;
  };
  registerQueryRoutes(app, { db: deps.db, query: knowledgeQuery, itemUrl: itemUrlOf });

  // U7: the inbox and preferences, the stale-and-due list and "still correct" confirmations.
  registerNotificationRoutes(app, {
    inbox: createInbox({ db: deps.db }),
    chatAvailable: Boolean(deps.u2?.systemTokens.chatbot),
  });
  registerFreshnessRoutes(app, {
    attention: createAttention({ db: deps.db, now: services.now }),
    confirmations: createConfirmations({ db: deps.db }),
  });

  // U9: extraction's internal routes for the worker, and the Admin's cap and status.
  const extraction = createExtraction({
    db: deps.db,
    queue: services.queue,
    notify: services.notify,
    metrics: createExtractionMetrics(metrics.registry),
    now: services.now,
  });
  app.decorate('extraction', extraction);
  registerExtractionInternalRoutes(app, extraction);
  registerExtractionSettingsRoutes(app, extraction);

  // U8: the worker's internal ingestion routes.
  if (deps.ingestion) {
    registerIngestionInternalRoutes(app, deps.ingestion);
    registerIngestionRoutes(app, deps.ingestion);
  }

  // U15 SD4: MCP's limits, built here so the MCP module never holds the database handle (C7).
  const mcpLimits = {
    async read(principal: Principal) {
      const hit = await hitLimit(deps.db, LIMITS.mcpRead, principal.id);
      if (hit.allowed) return;
      metrics.rateLimited.inc({ limit: LIMITS.mcpRead.name });
      throw Object.assign(new ProblemError('rate-limited'), { retryAfter: hit.retryAfterSeconds });
    },
    answer: (principal: Principal) => limitAnswer(deps.db, principal),
  };

  // MCP is for agents' bearer tokens (C2).
  app.post(
    '/mcp',
    { config: { routeClass: 'org-signed-in', action: 'read' } },
    async (request, reply) => {
      const principal = request.principal;
      // U15 SD2 (BR1.3): only agent-purpose keys; the extraction account and system principals
      // (no purpose) are refused. Counted and logged without the credential.
      const refuse = (reason: 'unauthenticated' | 'not-agent') => {
        metrics.mcpRefused.inc({ reason });
        request.log.warn(
          { event: 'mcp_refused', reason, organisationId: request.organisation?.organisationId },
          'mcp refused',
        );
        return new ProblemError(reason === 'unauthenticated' ? 'unauthenticated' : 'forbidden');
      };
      if (!principal || principal.kind !== 'service-account') throw refuse('unauthenticated');
      if (principal.purpose !== 'agent') throw refuse('not-agent');
      const response = await handleMcpRequest(
        ctx,
        principal,
        {
          query: knowledgeQuery,
          itemUrl: itemUrlOf(request),
          limits: mcpLimits,
          log: (line) => request.log.info(line, 'mcp tool'),
        },
        toWebRequest(request),
        request.body,
      );
      return sendWebResponse(reply, response);
    },
  );

  if (deps.u2?.operatorAuth) {
    const db = services.db;
    registerOperatorRoutes(app, ctx, {
      operatorAuth: deps.u2.operatorAuth,
      limits: {
        async locked(email) {
          const [p, t] = await Promise.all([
            peekLimit(db, LIMITS.passwordAccount, `operator:${email}`),
            peekLimit(db, LIMITS.totp, `operator:${email}`),
          ]);
          return p.allowed && t.allowed
            ? { allowed: true, retryAfterSeconds: 0 }
            : {
                allowed: false,
                retryAfterSeconds: Math.max(p.retryAfterSeconds, t.retryAfterSeconds),
              };
        },
        async failed(email, kind) {
          await hitLimit(
            db,
            kind === 'totp' ? LIMITS.totp : LIMITS.passwordAccount,
            `operator:${email}`,
          );
        },
      },
      async twoFactorEnabled(email) {
        const row = await db
          .selectFrom('operator_user')
          .select('twoFactorEnabled')
          .where('email', '=', email)
          .executeTakeFirst();
        return row?.twoFactorEnabled === true;
      },
    });
  } else {
    // No operator instance (self-hosted): the operator paths still have a class, and answer 404.
    app.all(
      '/operator/*',
      { config: { routeClass: 'operator', installMode: 'hosted' } },
      async () => {
        throw new ProblemError('not-found');
      },
    );
  }

  return app;
}

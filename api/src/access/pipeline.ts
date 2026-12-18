/**
 * The request pipeline (security design, W3) and its route classes. Every route is registered
 * under exactly one class; a route without one stops start-up. One `onRequest` hook runs the
 * class's steps in order, each stopping the request on failure:
 *   1 client address (Fastify `trustProxy`: the private network only)
 *   2 organisation (address, or `X-Organisation-Id` on the internal address) and its status
 *   3 credential (session, API-key token, or system credential)
 *   4 same organisation   5 principal with effective role   6 permission (route `action`)
 */
import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Auth } from '@ce/db/auth';
import type { ServiceDeps } from '../deps.ts';
import { ProblemError } from '../domain/errors.ts';
import {
  extractionAccount,
  loadPrincipal,
  requireAction,
  resolveChatIdentity,
  type Action,
} from '../identity/index.ts';
import {
  findOrganisationById,
  organisationForChatWorkspace,
  type OperatorAuth,
} from '../tenancy/index.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import type { ApiMetrics } from '../metrics.ts';
import { toWebRequest } from '../web-request.ts';
import { checkOrigin } from './origin.ts';
import { addressFromHost } from './organisation.ts';
import { resolvePrincipal } from './principal.ts';

export const ROUTE_CLASSES = [
  'health',
  'org-public',
  'first-run',
  'bare',
  'org-signed-in',
  'internal',
  'internal-chatbot',
  'operator',
  'operator-public',
] as const;
export type RouteClass = (typeof ROUTE_CLASSES)[number];

/** Step 1: Caddy's forwarded-for header is believed only from the private Compose network. */
export const TRUSTED_PROXIES = [
  '127.0.0.0/8',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '::1/128',
  'fc00::/7',
];

/** The api's own name on the private network: the internal address (contract C1). */
export const INTERNAL_HOST = 'api';

declare module 'fastify' {
  interface FastifyContextConfig {
    routeClass?: RouteClass;
    /** Step 6: the action the route needs (org-signed-in routes). */
    action?: Action;
    /** `hosted` routes answer 404 on a self-hosted install, `self-hosted` the other way. */
    installMode?: 'hosted' | 'self-hosted';
    /** internal-chatbot: the call names no organisation (by-address lookup, observations). */
    noOrganisation?: boolean;
  }
  interface FastifyRequest {
    operatorId?: string;
    problemCode?: string;
  }
  interface FastifyInstance {
    routeClasses: { route: string; routeClass: string | undefined }[];
  }
}

/** Records each route's class; start-up (ready) fails when any route has none. */
export function enforceRouteClasses(app: FastifyInstance) {
  app.decorate('routeClasses', [] as FastifyInstance['routeClasses']);
  app.addHook('onRoute', (route) => {
    if (([] as string[]).concat(route.method).every((m) => m === 'HEAD' || m === 'OPTIONS')) return;
    app.routeClasses.push({
      route: `${String(route.method)} ${route.url}`,
      routeClass: route.config?.routeClass,
    });
  });
  app.addHook('onReady', async () => {
    const missing = app.routeClasses.filter(
      (r) => !ROUTE_CLASSES.includes(r.routeClass as RouteClass),
    );
    if (missing.length > 0)
      throw new Error(`every route needs a route class: ${missing.map((m) => m.route).join(', ')}`);
  });
}

export interface PipelineDeps {
  services: ServiceDeps;
  auth: Auth;
  operatorAuth?: OperatorAuth;
  baseDomain: string;
  publicPort: number;
  operatorAddress?: string;
  systemTokens: { worker?: string; chatbot?: string };
  metrics: ApiMetrics;
}

const hostName = (request: FastifyRequest) =>
  (request.headers.host ?? '').trim().toLowerCase().replace(/:\d+$/, '');

const sameSecret = (given: string, expected: string | undefined) => {
  if (!expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

function bearer(request: FastifyRequest) {
  return /^Bearer\s+(\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
}

export function pipelineHook(d: PipelineDeps) {
  const notFound = () => new ProblemError('not-found');
  const mode = d.services.install.installMode;

  async function organisationOf(request: FastifyRequest, internal: boolean) {
    let org;
    if (internal) {
      const id = request.headers['x-organisation-id'];
      org = typeof id === 'string' ? await findOrganisationById(d.services.db, id) : undefined;
    } else {
      const address = addressFromHost(request.headers.host ?? '', d.baseDomain);
      org = address
        ? await d.services.db
            .selectFrom('organisations')
            .select(['organisation_id as organisationId', 'address', 'status'])
            .where('address', '=', address)
            .executeTakeFirst()
        : undefined;
    }
    if (!org) throw notFound();
    if (org.status === 'suspended') {
      d.metrics.suspendedRefusals.inc({ organisation_id: org.organisationId });
      throw new ProblemError('organisation-suspended');
    }
    request.organisation = {
      organisationId: org.organisationId,
      address: org.address,
      status: org.status,
    };
    return org;
  }

  /** Steps 3 to 5 on the internal address: only a system credential (worker or chatbot). */
  async function systemPrincipal(request: FastifyRequest, organisationId: string) {
    const token = bearer(request) ?? '';
    const acting = request.headers['x-acting-chat-identity'];
    if (sameSecret(token, d.systemTokens.chatbot) && typeof acting === 'string') {
      const [platform, workspace, ...user] = acting.split(':');
      const externalUserId = user.join(':');
      if (!platform || !workspace || !externalUserId) throw new ProblemError('forbidden');
      if ((await organisationForChatWorkspace(d.services, platform, workspace)) !== organisationId)
        throw notFound();
      const userId = await resolveChatIdentity(d.services, organisationId, {
        platform,
        externalWorkspaceId: workspace,
        externalUserId,
      });
      if (!userId) throw new ProblemError('forbidden');
      return {
        ...(await loadPrincipal(d.services.db, { kind: 'user', id: userId, organisationId })),
        via: 'system' as const,
      };
    }
    if (sameSecret(token, d.systemTokens.worker) && typeof acting !== 'string') {
      const account = await withOrganisation(d.services.db, organisationId, (trx) =>
        extractionAccount(trx),
      );
      if (!account) throw new ProblemError('unauthenticated');
      return {
        kind: 'service-account' as const,
        id: account.serviceAccountId,
        role: account.role,
        organisationId,
        via: 'system' as const,
      };
    }
    throw new ProblemError('unauthenticated');
  }

  return async (request: FastifyRequest) => {
    const config = request.routeOptions.config;
    const routeClass = config?.routeClass;
    if (!routeClass || routeClass === 'health') return;
    if (config.installMode && config.installMode !== mode) throw notFound();
    const host = hostName(request);
    const internal = host === INTERNAL_HOST;

    switch (routeClass) {
      case 'bare':
        if (host !== d.baseDomain.toLowerCase()) throw notFound();
        return;
      case 'operator':
      case 'operator-public': {
        if (mode !== 'hosted' || !d.operatorAuth || host !== d.operatorAddress) throw notFound();
        if (routeClass === 'operator-public') return;
        const session = await d.operatorAuth.api.getSession({
          headers: toWebRequest(request).headers,
        });
        if (!session) throw new ProblemError('unauthenticated');
        request.operatorId = session.user.id;
        return;
      }
      case 'internal': {
        if (!internal) throw notFound();
        const org = await organisationOf(request, true);
        if (!sameSecret(bearer(request) ?? '', d.systemTokens.worker))
          throw new ProblemError('unauthenticated');
        request.organisation = {
          organisationId: org.organisationId,
          address: org.address,
          status: org.status,
        };
        return;
      }
      // U16 SD2: only the chatbot's own token; routes that act inside one organisation name it.
      case 'internal-chatbot': {
        if (!internal) throw notFound();
        if (!sameSecret(bearer(request) ?? '', d.systemTokens.chatbot))
          throw new ProblemError('unauthenticated');
        if (config.noOrganisation) return;
        const org = await organisationOf(request, true);
        request.organisation = {
          organisationId: org.organisationId,
          address: org.address,
          status: org.status,
        };
        return;
      }
      case 'org-public':
      case 'first-run':
        if (internal) throw notFound();
        await organisationOf(request, false);
        return;
      case 'org-signed-in': {
        const org = await organisationOf(request, internal);
        const started = performance.now();
        if (internal) {
          request.principal = await systemPrincipal(request, org.organisationId);
        } else {
          // U1's credential step (session or API key, same organisation), then U2's step 5.
          const credential = await resolvePrincipal({
            db: d.services.db,
            auth: d.auth,
            headers: toWebRequest(request).headers,
            organisation: { organisationId: org.organisationId },
          });
          request.principal = {
            ...(await loadPrincipal(d.services.db, {
              kind: credential.kind,
              id: credential.id,
              organisationId: org.organisationId,
            })),
            via: credential.via,
          };
          checkOrigin({
            address: org.address,
            baseDomain: d.baseDomain,
            publicPort: d.publicPort,
            method: request.method,
            via: credential.via === 'session' ? 'session' : 'bearer',
            origin: request.headers.origin,
          });
        }
        if (config.action) requireAction(request.principal, config.action);
        d.metrics.accessCheck.observe((performance.now() - started) / 1000);
        return;
      }
    }
  };
}

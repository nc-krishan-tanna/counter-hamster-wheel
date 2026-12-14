/**
 * U6's routes (C1 additive): the reviews inbox and proposal page, resubmission, withdrawal,
 * support, the support settings, drafts and gap requests. Each is validated against
 * `api/openapi/v1.yaml`; the organisation and the actor come from the signed-in principal. Writes
 * share per-organisation limits (security design, Limits).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ProposalChanges, ProposalStatus } from '@ce/db/schema';
import type { Principal } from '../access/principal.ts';
import { hitLimit, LIMITS, type LimitRule } from '../access/rate-limits.ts';
import type { Db } from '../db/pool.ts';
import { ProblemError } from '../domain/errors.ts';
import { etagOf } from '../domain/etag.ts';
import type { Knowledge } from '../domain/knowledge.ts';
import type { ProposeOptions } from '../domain/propose.ts';
import type { ApiMetrics } from '../metrics.ts';
import { fastifyPath, routeSchema } from '../openapi.ts';
import { proposalView } from '../views.ts';
import { acceptGap, dismissGap, listGapsFor, raiseGap } from './gaps.ts';
import {
  deleteDraftFor,
  getDraftFor,
  listDraftsFor,
  saveDraft,
  submitDraft,
  updateDraftFor,
} from './drafts.ts';
import { listInbox, proposalDetail } from './inbox.ts';
import { resubmit } from './resubmit.ts';
import { getSettings, saveSettings } from './settings.ts';
import { addSupport } from './support.ts';
import { withdraw } from './withdraw.ts';

type Method = 'get' | 'post' | 'put' | 'delete';

export function registerProposalRoutes(
  app: FastifyInstance,
  deps: { db: Db; knowledge: Knowledge; metrics: ApiMetrics; queue?: ProposeOptions['queue'] },
) {
  const principalOf = (request: FastifyRequest): Principal => {
    if (!request.principal) throw new ProblemError('unauthenticated');
    return request.principal;
  };
  const route = (method: Method, path: string, action: 'read' | 'propose' | 'admin' = 'read') => ({
    url: fastifyPath(path),
    method: method.toUpperCase() as 'GET',
    schema: routeSchema(path, method),
    config: { routeClass: 'org-signed-in' as const, action },
  });
  const limit = async (rule: LimitRule, principal: Principal) => {
    const hit = await hitLimit(deps.db, rule, principal.organisationId);
    if (hit.allowed) return;
    const refused = new ProblemError('rate-limited');
    refused.retryAfter = hit.retryAfterSeconds;
    throw refused;
  };
  const param = (request: FastifyRequest, name: string) =>
    (request.params as Record<string, string>)[name] as string;

  app.route({
    ...route('get', '/proposals'),
    handler: async (request) => {
      const q = request.query as {
        status?: ProposalStatus;
        mine?: boolean;
        proposer?: 'me';
        cursor?: string;
        limit: number;
      };
      const page = await listInbox(deps.db, principalOf(request), q);
      return { proposals: page.proposals.map((p) => proposalView(p)), nextCursor: page.nextCursor };
    },
  });

  app.route({
    ...route('get', '/proposals/{proposalId}'),
    handler: async (request, reply) => {
      const principal = principalOf(request);
      const view = await deps.knowledge.getVisibleProposal(principal, param(request, 'proposalId'));
      const detail = await proposalDetail(deps.db, principal, view.proposal);
      return reply.header('etag', view.etag).send({
        proposal: proposalView(view.proposal),
        currentVersion: view.currentVersion,
        baseVersion: view.baseVersion,
        ...detail,
      });
    },
  });

  app.route({
    ...route('put', '/proposals/{proposalId}', 'propose'),
    handler: async (request, reply) => {
      const principal = principalOf(request);
      await limit(LIMITS.proposalAct, principal);
      const body = request.body as { changes: ProposalChanges };
      const proposal = await resubmit(deps.db, principal, {
        proposalId: param(request, 'proposalId'),
        changes: body.changes,
        ifMatch: request.headers['if-match'] as string,
        ...(deps.queue ? { queue: deps.queue } : {}),
      });
      deps.metrics.proposalDecided.labels('resubmitted').inc();
      return reply.header('etag', etagOf(proposal)).send(proposalView(proposal));
    },
  });

  app.route({
    ...route('post', '/proposals/{proposalId}/withdrawal'),
    handler: async (request) => {
      const principal = principalOf(request);
      await limit(LIMITS.proposalAct, principal);
      const proposal = await withdraw(deps.db, principal, {
        proposalId: param(request, 'proposalId'),
      });
      deps.metrics.proposalDecided.labels('withdrawn').inc();
      return proposalView(proposal);
    },
  });

  app.route({
    ...route('post', '/proposals/{proposalId}/support'),
    handler: async (request, reply) => {
      const principal = principalOf(request);
      await limit(LIMITS.proposalAct, principal);
      const body = (request.body ?? {}) as { comment?: string };
      const result = await addSupport(deps.db, principal, {
        proposalId: param(request, 'proposalId'),
        ...(body.comment ? { comment: body.comment } : {}),
      });
      if (result.reassessProposalId) deps.metrics.reassessRequest.inc();
      return reply.code(201).send(result);
    },
  });

  app.route({
    ...route('get', '/settings/support', 'admin'),
    handler: async (request) => getSettings(deps.db, principalOf(request)),
  });
  app.route({
    ...route('put', '/settings/support', 'admin'),
    handler: async (request) => saveSettings(deps.db, principalOf(request), request.body),
  });

  // Drafts (BR1.7): private to their creator.
  app.route({
    ...route('get', '/drafts'),
    handler: async (request) => ({ drafts: await listDraftsFor(deps.db, principalOf(request)) }),
  });
  app.route({
    ...route('post', '/drafts', 'propose'),
    handler: async (request, reply) => {
      const principal = principalOf(request);
      await limit(LIMITS.draftWrite, principal);
      return reply.code(201).send(await saveDraft(deps.db, principal, request.body as never));
    },
  });
  app.route({
    ...route('get', '/drafts/{draftId}'),
    handler: async (request) =>
      getDraftFor(deps.db, principalOf(request), param(request, 'draftId')),
  });
  app.route({
    ...route('put', '/drafts/{draftId}', 'propose'),
    handler: async (request) => {
      const principal = principalOf(request);
      await limit(LIMITS.draftWrite, principal);
      return updateDraftFor(deps.db, principal, param(request, 'draftId'), request.body as never);
    },
  });
  app.route({
    ...route('delete', '/drafts/{draftId}', 'propose'),
    handler: async (request, reply) => {
      const principal = principalOf(request);
      await limit(LIMITS.draftWrite, principal);
      await deleteDraftFor(deps.db, principal, param(request, 'draftId'));
      return reply.code(204).send();
    },
  });
  app.route({
    ...route('post', '/drafts/{draftId}/submission', 'propose'),
    handler: async (request, reply) => {
      const principal = principalOf(request);
      await limit(LIMITS.proposalRaise, principal);
      const body = (request.body ?? {}) as { reason?: string };
      const proposal = await submitDraft(deps.db, principal, {
        draftId: param(request, 'draftId'),
        ...(body.reason ? { reason: body.reason } : {}),
        idempotencyKey: request.headers['idempotency-key'] as string,
        ...(deps.queue ? { queue: deps.queue } : {}),
      });
      // U19 (CC13): a draft with a proposalId revised that proposal (revision 2 or later).
      if (proposal.revision > 1) {
        deps.metrics.proposalDecided.labels('resubmitted').inc();
        return reply.header('etag', etagOf(proposal)).send(proposalView(proposal));
      }
      deps.metrics.proposalRaised.labels(proposal.origin).inc();
      return reply.code(201).send(proposalView(proposal));
    },
  });

  // Gap requests (BR7).
  app.route({
    ...route('get', '/gap-requests'),
    handler: async (request) => {
      const q = request.query as { status?: 'open' | 'accepted' | 'dismissed'; limit: number };
      return { gapRequests: await listGapsFor(deps.db, principalOf(request), q) };
    },
  });
  app.route({
    ...route('post', '/gap-requests'),
    handler: async (request, reply) => {
      const principal = principalOf(request);
      await limit(LIMITS.draftWrite, principal);
      const body = request.body as { question: string; nearestContextId?: string };
      return reply.code(201).send(
        await raiseGap(deps.db, principal, {
          question: body.question,
          ...(body.nearestContextId ? { nearestContextId: body.nearestContextId } : {}),
          idempotencyKey: request.headers['idempotency-key'] as string,
        }),
      );
    },
  });
  app.route({
    ...route('post', '/gap-requests/{gapRequestId}/acceptance'),
    handler: async (request) => {
      const out = await acceptGap(deps.db, principalOf(request), {
        gapRequestId: param(request, 'gapRequestId'),
      });
      return { gapRequest: out.gap, draft: out.draft };
    },
  });
  app.route({
    ...route('post', '/gap-requests/{gapRequestId}/dismissal'),
    handler: async (request) =>
      dismissGap(deps.db, principalOf(request), {
        gapRequestId: param(request, 'gapRequestId'),
        reason: (request.body as { reason: string }).reason,
      }),
  });
}

/**
 * The chatbot's two listeners (SD1, SD8). Public: Slack events and clicks, Teams messages and
 * `/chat/health`, behind Caddy's `/chat/*`. Private (never published): `/health`, `/metrics` and
 * the worker's `/chat/deliver`. Webhooks are acknowledged at once; the work runs on the queue.
 */
import { timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type { ApiClient } from './api-client.ts';
import type { Flow, Question } from './answer.ts';
import { BUSY_CARD } from './content.ts';
import type { Dedupe } from './dedupe.ts';
import type { Deliver } from './deliver.ts';
import type { GapHandler } from './gap.ts';
import type { KeyStore } from './keys.ts';
import type { Metrics } from './metrics.ts';
import type { WorkQueue } from './queue.ts';
import type { Replier, ReplyTarget } from './reply/index.ts';
import type { Link, OrganisationKeys, Platform } from './types.ts';
import { verifySlack } from './verify/slack.ts';
import { verifyTeams, type TeamsActivity, type TeamsValidator } from './verify/teams.ts';

export const BODY_LIMIT = 1_048_576;

export interface RouteDeps {
  /** Unset: chat is off. */
  systemToken: string | undefined;
  api: ApiClient;
  keys: KeyStore;
  dedupe: Dedupe;
  queue: WorkQueue;
  flow: Flow;
  gap: GapHandler;
  deliver: Deliver;
  replier: Replier;
  metrics: Metrics;
  validateTeams: TeamsValidator;
  allowTestHosts: boolean;
  /** Remembers which organisation a link belongs to, for key-health reports. */
  rememberOrganisation(linkId: string, organisationId: string): void;
  now?: () => number;
}

const hostOf = (request: FastifyRequest) => (request.headers.host ?? '').toLowerCase();

function sameToken(given: string | undefined, expected: string | undefined) {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Raw bytes are kept: the platforms sign the exact body. */
function rawBodies(app: FastifyInstance) {
  for (const type of ['application/json', 'application/x-www-form-urlencoded'])
    app.addContentTypeParser(type, { parseAs: 'buffer', bodyLimit: BODY_LIMIT }, (_r, body, done) =>
      done(null, body),
    );
}

export function publicApp(d: RouteDeps): FastifyInstance {
  const app = Fastify({ bodyLimit: BODY_LIMIT, logger: false });
  rawBodies(app);
  const now = d.now ?? Date.now;

  app.get('/chat/health', async (_request, reply) => {
    if (!d.systemToken) return { chat: 'off' };
    if (await d.api.ping(AbortSignal.timeout(2_000))) return { chat: 'on' };
    return reply.code(503).send({ chat: 'unavailable' });
  });

  // Chat off: nothing else under /chat answers.
  app.addHook('onRequest', async (request, reply) => {
    if (!d.systemToken && request.url !== '/chat/health') return reply.code(404).send();
  });

  /** The organisation for this host, or a refusal already sent. */
  async function organisationFor(
    request: FastifyRequest,
    platform: Platform,
  ): Promise<OrganisationKeys | 'refused' | 'unavailable'> {
    try {
      const found = await d.keys.get(hostOf(request), platform);
      if (!found) {
        d.metrics.refusal('unknown-address');
        return 'refused';
      }
      for (const link of found.links)
        d.rememberOrganisation(link.chatWorkspaceId, found.organisationId);
      return found;
    } catch {
      return 'unavailable';
    }
  }

  /** Runs the job on the queue, or tells the person the assistant is busy. */
  function enqueue(q: Question) {
    const accepted = d.queue.add(async () => {
      await d.flow.run(q);
    });
    if (!accepted) {
      d.metrics.question(q.platform, 'busy');
      void d.replier.session(q.link, q.target).send(BUSY_CARD);
    }
  }

  app.post('/chat/slack/events', async (request, reply) => {
    const org = await organisationFor(request, 'slack');
    if (org === 'unavailable') return reply.code(503).send();
    if (org === 'refused') return reply.code(401).send();
    const verdict = verifySlack({
      kind: 'events',
      links: org.links,
      headers: request.headers,
      rawBody: request.body as Buffer,
      nowMs: now(),
    });
    if (!verdict.ok) {
      d.metrics.refusal(verdict.reason);
      return reply.code(401).send();
    }
    if (verdict.kind === 'url_verification') return { challenge: verdict.challenge };
    if (verdict.kind !== 'event') return reply.code(200).send();

    const body = verdict.payload as {
      event_id?: string;
      event?: {
        type?: string;
        channel?: string;
        channel_type?: string;
        user?: string;
        text?: string;
        ts?: string;
        thread_ts?: string;
        bot_id?: string;
        subtype?: string;
      };
    };
    const e = body.event;
    if (!e || e.bot_id || e.subtype || !e.user || !e.channel || typeof e.text !== 'string')
      return reply.code(200).send();
    if (body.event_id && d.dedupe.seen(`slack:${body.event_id}`)) return reply.code(200).send();

    const dm = e.type === 'message' && e.channel_type === 'im';
    const mention = e.type === 'app_mention';
    if (!dm && !mention) return reply.code(200).send();
    const target: ReplyTarget = dm
      ? { kind: 'slack-dm', channelId: e.channel }
      : {
          kind: 'slack-ephemeral',
          channelId: e.channel,
          userId: e.user,
          threadTs: e.thread_ts ?? e.ts ?? '',
        };
    enqueue({
      platform: 'slack',
      organisationId: org.organisationId,
      link: verdict.link,
      userId: e.user,
      text: e.text.replace(/<@[A-Z0-9]+>/g, ''),
      arrivedAt: now(),
      target,
      dmReference: dm ? { channelId: e.channel } : undefined,
    });
    return reply.code(200).send();
  });

  app.post('/chat/slack/interactions', async (request, reply) => {
    const org = await organisationFor(request, 'slack');
    if (org === 'unavailable') return reply.code(503).send();
    if (org === 'refused') return reply.code(401).send();
    const verdict = verifySlack({
      kind: 'interactions',
      links: org.links,
      headers: request.headers,
      rawBody: request.body as Buffer,
      nowMs: now(),
    });
    if (!verdict.ok) {
      d.metrics.refusal(verdict.reason);
      return reply.code(401).send();
    }
    if (verdict.kind !== 'interaction') return reply.code(200).send();
    const p = verdict.payload as {
      user?: { id?: string };
      response_url?: string;
      actions?: { value?: string }[];
    };
    const value = p.actions?.[0]?.value;
    if (!p.user?.id || !p.response_url || !value) return reply.code(200).send();
    const accepted = d.queue.add(async () => {
      await d.gap.handle({
        platform: 'slack',
        organisationId: org.organisationId,
        link: verdict.link,
        userId: p.user?.id ?? '',
        value,
        target: { kind: 'slack-response', responseUrl: p.response_url ?? '' },
      });
    });
    void accepted;
    return reply.code(200).send();
  });

  app.post('/chat/teams/messages', async (request, reply) => {
    const org = await organisationFor(request, 'teams');
    if (org === 'unavailable') return reply.code(503).send();
    if (org === 'refused') return reply.code(401).send();
    let activity: TeamsActivity & {
      text?: string;
      value?: { q?: string; u?: string };
      from?: { id?: string };
      conversation?: { id?: string; conversationType?: string };
    };
    try {
      activity = JSON.parse((request.body as Buffer).toString('utf8'));
    } catch {
      d.metrics.refusal('body');
      return reply.code(401).send();
    }
    const verdict = await verifyTeams({
      links: org.links,
      authHeader: request.headers.authorization ?? '',
      activity,
      validate: d.validateTeams,
      allowTestHosts: d.allowTestHosts,
    });
    if (!verdict.ok) {
      d.metrics.refusal(verdict.reason);
      return reply.code(401).send();
    }
    const userId = activity.from?.id;
    const conversationId = activity.conversation?.id;
    if (activity.type !== 'message' || !userId || !conversationId) return reply.code(200).send();
    if (activity.id && d.dedupe.seen(`teams:${activity.id}`)) return reply.code(200).send();

    const personal = activity.conversation?.conversationType === 'personal';
    const target: ReplyTarget = personal
      ? { kind: 'teams-dm', serviceUrl: verdict.serviceUrl, conversationId }
      : {
          kind: 'teams-dm-with-note',
          serviceUrl: verdict.serviceUrl,
          channelConversationId: conversationId,
          userId,
          tenantId: verdict.link.externalWorkspaceId,
        };
    if (activity.value && typeof activity.value === 'object') {
      const submitted = JSON.stringify(activity.value);
      d.queue.add(async () => {
        await d.gap.handle({
          platform: 'teams',
          organisationId: org.organisationId,
          link: verdict.link,
          userId,
          value: submitted,
          target: personal
            ? target
            : { kind: 'teams-dm', serviceUrl: verdict.serviceUrl, conversationId },
        });
      });
      return reply.code(200).send();
    }
    enqueue({
      platform: 'teams',
      organisationId: org.organisationId,
      link: verdict.link,
      userId,
      text: (activity.text ?? '').replace(/<at>.*?<\/at>/g, ''),
      arrivedAt: now(),
      target,
      teams: { serviceUrl: verdict.serviceUrl, conversationId },
      dmReference: personal ? { serviceUrl: verdict.serviceUrl, conversationId } : undefined,
    });
    return reply.code(200).send();
  });

  return app;
}

export function privateApp(d: RouteDeps): FastifyInstance {
  const app = Fastify({ bodyLimit: BODY_LIMIT, logger: false });
  app.get('/health', async () => ({ status: 'ok' }));
  app.get('/metrics', async (_request, reply) =>
    reply
      .header('content-type', d.metrics.registry.contentType)
      .send(await d.metrics.registry.metrics()),
  );
  // RD2: one delivery per notification at a time; a second one in flight is told to retry.
  const inFlight = new Set<string>();
  app.post('/internal/deliveries', async (request, reply) => {
    if (!d.systemToken) return reply.code(404).send();
    const auth = request.headers.authorization?.replace(/^Bearer\s+/i, '');
    if (!sameToken(auth, d.systemToken)) return reply.code(401).send();
    // Ids only: a body carrying text (or anything else) is refused, so the worker cannot send words.
    const body = request.body as Record<string, unknown> | null;
    const { organisationId, notificationId } = body ?? {};
    if (
      Object.keys(body ?? {}).length !== 2 ||
      typeof organisationId !== 'string' ||
      typeof notificationId !== 'string'
    )
      return reply.code(422).send();
    if (inFlight.has(notificationId)) return reply.code(503).send();
    inFlight.add(notificationId);
    try {
      const outcome = await d.deliver({ organisationId, notificationId });
      d.metrics.delivery(outcome);
      return reply.code(outcome === 'delivered' ? 200 : outcome === 'skipped' ? 410 : 503).send();
    } finally {
      inFlight.delete(notificationId);
    }
  });
  return app;
}

export type { Link };

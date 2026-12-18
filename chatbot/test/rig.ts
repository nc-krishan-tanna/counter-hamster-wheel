/**
 * A rig for the flow tests: stand-in `api`, Slack and Teams servers with the happy-path answers,
 * the real outbound wrapper (test hosts on), replier and flow, budgets scaled for tests.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { createApiClient } from '../src/api-client.ts';
import { createFlow, type FlowMetrics, type Budgets } from '../src/answer.ts';
import { createOutbound } from '../src/http.ts';
import { createReplier } from '../src/reply/index.ts';
import type { Question } from '../src/answer.ts';
import type { Link } from '../src/types.ts';
import { BOT_TOKEN, standIn, type StandIn } from './helpers.ts';

export const DAY = 86_400_000;
export const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

export const result = (o: Partial<Record<string, unknown>> = {}) => ({
  itemId: 'item-1',
  type: 'rule',
  title: 'Discount policy',
  owners: [{ kind: 'user', ref_id: 'u1', name: 'Priya' }],
  sources: [],
  freshness: 'fresh',
  lastReviewedAt: daysAgo(12),
  pendingChange: false,
  url: 'https://acme.example/#/items/item-1',
  ...o,
});

export const slackLink: Link = {
  chatWorkspaceId: 'link-slack',
  externalWorkspaceId: 'T1',
  credentials: { botToken: BOT_TOKEN, signingSecret: 's' },
};
export const teamsLink: Link = {
  chatWorkspaceId: 'link-teams',
  externalWorkspaceId: 'tenant-1',
  credentials: { appId: 'app-1', appPassword: 'pw' },
};

type Json = (request: { body?: unknown; params?: unknown; query?: unknown }) => unknown;
export interface Behaviour {
  identity?: Json;
  search?: Json;
  item?: Json;
  answers?: Json;
  gap?: Json;
  health?: Json;
  slackPost?: Json;
  slackEphemeral?: Json;
  teamsCreate?: Json;
  slackUser?: Json;
  notification?: Json;
}

/** Makes a stand-in answer with a status code and a problem body. */
export const status = (code: number, body: object): never => {
  throw Object.assign(new Error('status'), { replyStatus: code, replyBody: body });
};

export async function rig(b: Behaviour = {}, budgets: Partial<Budgets> = {}) {
  const run =
    (fn: Json | undefined, fallback: unknown) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        return fn ? await fn(request) : fallback;
      } catch (error) {
        const e = error as { replyStatus?: number; replyBody?: object };
        return reply.code(e.replyStatus ?? 500).send(e.replyBody ?? { code: 'boom' });
      }
    };
  const api = await standIn({
    'POST /internal/chat/identities': run(b.identity, { needsRefresh: false }),
    'GET /v1/query/search': run(b.search, { results: [result()] }),
    'GET /v1/items/:id': run(b.item, { content: 'Discounts above 15% need finance approval.' }),
    'POST /v1/query/answers': run(b.answers, {
      status: 'answered',
      answer: 'Discounts over 15% need sign-off from finance.',
      aiGenerated: true,
      citations: [
        {
          itemId: 'item-1',
          title: 'Discount policy',
          owners: [{ name: 'Priya' }],
          url: 'https://acme.example/#/items/item-1',
        },
      ],
      results: [result()],
    }),
    'POST /v1/gap-requests': run(b.gap, { gapRequestId: 'g1' }),
    'GET /internal/chat/notifications/:id': run(b.notification, {}),
    'POST /internal/chat/notifications/:id/chat-delivered': (_r, reply) => reply.code(204).send(),
    'POST /internal/chat/workspaces/:id/health': (_r, reply) => reply.code(204).send(),
  });
  const slack = await standIn({
    'POST /api/chat.postMessage': run(b.slackPost, { ok: true, ts: '100.1' }),
    'POST /api/chat.postEphemeral': run(b.slackEphemeral, { ok: true, message_ts: '100.2' }),
    'POST /api/conversations.open': () => ({ ok: true, channel: { id: 'D-OPENED' } }),
    'GET /api/users.info': run(b.slackUser, {
      ok: true,
      user: { profile: { email: 'sam@acme.example' } },
    }),
    'POST /hooks/response': () => ({ ok: true }),
  });
  const teams = await standIn({
    'POST /ms/:tenant/oauth2/v2.0/token': () => ({ access_token: 'teams-token', expires_in: 3600 }),
    'POST /v3/conversations': run(b.teamsCreate, { id: 'conv-dm' }),
    'POST /v3/conversations/:cid/activities': () => ({ id: 'act-1' }),
    'PUT /v3/conversations/:cid/activities/:aid': () => ({ id: 'act-1' }),
    'GET /v3/conversations/:cid/members/:uid': () => ({ email: 'sam@acme.example' }),
  });
  const outbound = createOutbound({ slackApiUrl: `${slack.url}/api`, allowTestHosts: true });
  const keyResults: [string, boolean][] = [];
  const replier = createReplier({
    outbound,
    slackApiUrl: `${slack.url}/api`,
    teamsLoginUrl: `${teams.url}/ms`,
    onKeyResult: (linkId, ok) => void keyResults.push([linkId, ok]),
  });
  const client = createApiClient({ baseUrl: api.url, token: 'system-token' });
  const metrics = {
    questions: [] as [string, string][],
    step1: [] as [string, number, boolean][],
    step2: [] as number[],
  };
  const flowMetrics: FlowMetrics = {
    question: (platform, outcome) => void metrics.questions.push([platform, outcome]),
    stepOne: (platform, seconds, skipped) => void metrics.step1.push([platform, seconds, skipped]),
    stepTwo: (_platform, seconds) => void metrics.step2.push(seconds),
  };
  const flow = createFlow({ api: client, replier, metrics: flowMetrics, budgets });
  const slackPosts = () =>
    slack.calls
      .filter((c) => /chat\.post(Message|Ephemeral)/.test(c.url))
      .map((c) => c.body as Record<string, unknown>);
  return {
    api,
    slack,
    teams,
    replier,
    flow,
    apiClient: client,
    metrics,
    keyResults,
    slackPosts,
    async close() {
      await Promise.all([api.close(), slack.close(), teams.close()] as Promise<void>[]);
    },
  };
}
export type Rig = Awaited<ReturnType<typeof rig>>;

/** All the text in a Slack message's blocks, markup removed. */
export function slackText(body: Record<string, unknown>) {
  const blocks = (body.blocks ?? []) as {
    text?: { text?: string };
    elements?: { text?: unknown }[];
  }[];
  return blocks
    .flatMap((b) => [
      b.text?.text,
      ...(b.elements ?? []).map((e) =>
        typeof e.text === 'string' ? e.text : (e.text as { text?: string } | undefined)?.text,
      ),
    ])
    .filter((t): t is string => typeof t === 'string')
    .map((t) =>
      t
        .replace(/<([^|>]+)\|([^>]+)>/g, '$2 ($1)')
        .replace(/\*/g, '')
        .trim(),
    );
}

/** All the text in a Teams Adaptive Card activity, in order. */
export function teamsText(activity: Record<string, unknown>) {
  const card = (
    (activity.attachments ?? []) as {
      content?: { body?: { text?: string }[]; actions?: { title?: string; url?: string }[] };
    }[]
  )[0]?.content;
  return [
    ...(card?.body ?? []).map((b) => b.text).filter((t): t is string => typeof t === 'string'),
    ...(card?.actions ?? [])
      .map((a) => (a.url ? `${a.title} (${a.url})` : a.title))
      .filter((t): t is string => !!t),
  ].map((t) => t.replace(/\*\*/g, '').replace(/^> /, '').trim());
}

export const slackDm = (text: string, o: Partial<Question> = {}): Question => ({
  platform: 'slack',
  organisationId: 'org-1',
  link: slackLink,
  userId: 'U1',
  text,
  arrivedAt: Date.now(),
  target: { kind: 'slack-dm', channelId: 'D1' },
  dmReference: { channelId: 'D1' },
  ...o,
});

export const slackChannel = (text: string, o: Partial<Question> = {}): Question =>
  slackDm(text, {
    target: { kind: 'slack-ephemeral', channelId: 'C1', threadTs: '50.1', userId: 'U1' },
    dmReference: undefined,
    ...o,
  });

export const teamsDm = (text: string, serviceUrl: string, o: Partial<Question> = {}): Question => ({
  platform: 'teams',
  organisationId: 'org-1',
  link: teamsLink,
  userId: 'U1',
  text,
  arrivedAt: Date.now(),
  target: { kind: 'teams-dm', serviceUrl, conversationId: 'conv-1' },
  teams: { serviceUrl, conversationId: 'conv-1' },
  dmReference: { serviceUrl, conversationId: 'conv-1' },
  ...o,
});

export const teamsChannel = (
  text: string,
  serviceUrl: string,
  o: Partial<Question> = {},
): Question =>
  teamsDm(text, serviceUrl, {
    target: {
      kind: 'teams-dm-with-note',
      serviceUrl,
      channelConversationId: 'chan-1;messageid=9',
      userId: 'U1',
      tenantId: 'tenant-1',
    },
    teams: { serviceUrl, conversationId: 'chan-1;messageid=9' },
    dmReference: undefined,
    ...o,
  });

export type { StandIn };

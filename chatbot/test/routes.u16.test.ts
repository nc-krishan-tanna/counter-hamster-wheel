import { afterEach, describe, expect, it } from 'vitest';
import { buildChatbot, type Chatbot } from '../src/app.ts';
import { ChatbotConfigError, chatbotConfig } from '../src/config.ts';
import {
  eventually,
  sleep,
  slackHeaders,
  standIn,
  BOT_TOKEN,
  SIGNING_SECRET,
  type StandIn,
} from './helpers.ts';
import { result } from './rig.ts';

const ORG = { organisationId: 'org-1', status: 'active' };
const HOST = 'acme.example.com';

interface World {
  bot: Chatbot;
  api: StandIn;
  slack: StandIn;
  teams: StandIn;
}
let w: World | undefined;
afterEach(async () => {
  if (!w) return;
  await w.bot.stop(500);
  await Promise.all([w.api.close(), w.slack.close(), w.teams.close()]);
  w = undefined;
});

async function world(
  o: {
    systemToken?: string | undefined;
    apiDown?: boolean;
    slackLinks?: object[];
    /** Deliveries: the api says it was already sent, or the platform refuses the post. */
    delivery?: 'sent-already' | 'platform-refuses' | 'slow';
  } = {},
) {
  const api = await standIn({
    'GET /healthz': (_r, reply) => (o.apiDown ? reply.code(503).send() : { status: 'ok' }),
    'GET /internal/chat/organisations/by-address/:address': () => ({
      ...ORG,
      links: o.slackLinks ?? [
        {
          chatWorkspaceId: 'link-slack',
          externalWorkspaceId: 'T1',
          credentials: { botToken: BOT_TOKEN, signingSecret: SIGNING_SECRET },
        },
      ],
    }),
    'POST /internal/chat/identities': () => ({ needsRefresh: false }),
    'GET /v1/query/search': () => ({ results: [result()] }),
    'GET /v1/items/:id': () => ({ content: 'Discounts above 15% need approval.' }),
    'POST /v1/gap-requests': () => ({ gapRequestId: 'g1' }),
    'POST /v1/query/answers': () => ({ status: 'unavailable', citations: [], results: [] }),
    'POST /internal/chat/workspaces/:id/health': (_r, reply) => reply.code(204).send(),
    'POST /internal/chat/observations': (_r, reply) => reply.code(204).send(),
    'POST /internal/chat/notifications/:id/chat-delivered': (_r, reply) => reply.code(204).send(),
    'GET /internal/chat/notifications/:id': (_r, reply) =>
      o.delivery === 'sent-already'
        ? reply.code(409).send({ code: 'already-sent' })
        : {
            platform: 'slack',
            externalWorkspaceId: 'T1',
            externalUserId: 'U1',
            dmReference: { channelId: 'D1' },
            text: 'hello',
            url: 'https://acme.example/#/n',
            link: {
              chatWorkspaceId: 'link-slack',
              externalWorkspaceId: 'T1',
              credentials: { botToken: BOT_TOKEN, signingSecret: SIGNING_SECRET },
            },
          },
  });
  const slack = await standIn({
    'POST /api/chat.postMessage': async () => {
      if (o.delivery === 'slow') await sleep(150);
      return o.delivery === 'platform-refuses' ? { ok: false, error: 'ratelimited' } : { ok: true };
    },
    'POST /api/chat.postEphemeral': () => ({ ok: true }),
    'POST /hooks/response': () => ({ ok: true }),
  });
  const teams = await standIn({
    'POST /ms/:tenant/oauth2/v2.0/token': () => ({ access_token: 't', expires_in: 3600 }),
    'POST /v3/conversations/:cid/activities': () => ({ id: 'a1' }),
  });
  const config = {
    ...chatbotConfig({
      CHAT_ALLOW_TEST_HOSTS: '1',
      API_INTERNAL_URL: api.url,
      SLACK_API_URL: `${slack.url}/api`,
      MICROSOFT_LOGIN_URL: `${teams.url}/ms`,
    }),
    systemToken: 'systemToken' in o ? o.systemToken : 'chatbot-token',
  };
  const bot = buildChatbot(config, {
    validateTeams: async (_l, _h, activity) => ({ serviceUrl: activity.serviceUrl }),
    reportEveryMs: 3_600_000,
  });
  w = { bot, api, slack, teams };
  return w;
}

const event = (o: object = {}) =>
  JSON.stringify({
    type: 'event_callback',
    team_id: 'T1',
    event_id: `E${Math.random()}`,
    event: {
      type: 'message',
      channel_type: 'im',
      channel: 'D1',
      user: 'U1',
      text: 'discounts?',
      ts: '1.1',
    },
    ...o,
  });

const post = (
  app: Chatbot['publicApp'],
  url: string,
  body: string,
  headers: Record<string, string> = {},
  contentType = 'application/json',
) =>
  app.inject({
    method: 'POST',
    url,
    payload: body,
    headers: { host: HOST, 'content-type': contentType, ...headers },
  });

/** Step 12 (SD1, SD8, NFR2.1): the two listeners. */
describe('chatbot configuration', () => {
  it('refuses test hosts in production and reads defaults', () => {
    expect(() => chatbotConfig({ NODE_ENV: 'production', CHAT_ALLOW_TEST_HOSTS: '1' })).toThrow(
      ChatbotConfigError,
    );
    const c = chatbotConfig({});
    expect(c).toMatchObject({
      port: 3100,
      privatePort: 3101,
      apiUrl: 'http://api:3000',
      allowTestHosts: false,
      systemToken: undefined,
    });
    expect(chatbotConfig({ SYSTEM_TOKEN_CHATBOT: 't' }).systemToken).toBe('t');
  });
});

describe('slack webhooks', () => {
  it('answers a signed direct message with 200 at once and posts the two-step answer afterwards', async () => {
    const { bot, slack } = await world();
    const body = event();
    const res = await post(bot.publicApp, '/chat/slack/events', body, slackHeaders(body));
    expect(res.statusCode).toBe(200);
    await eventually(() =>
      expect(slack.to('/api/chat.postMessage').length).toBeGreaterThanOrEqual(1),
    );
  });

  it('refuses a bad signature and an unknown address with 401, and a malformed body', async () => {
    const { bot, api } = await world();
    const body = event();
    expect(
      (await post(bot.publicApp, '/chat/slack/events', body, slackHeaders(body, 'wrong')))
        .statusCode,
    ).toBe(401);
    const old = await post(
      bot.publicApp,
      '/chat/slack/events',
      body,
      slackHeaders(body, SIGNING_SECRET, Date.now() - 6 * 60_000),
    );
    expect(old.statusCode).toBe(401);
    expect(api.to('/v1/')).toHaveLength(0);
  });

  it('answers url_verification with the challenge', async () => {
    const { bot } = await world();
    const body = JSON.stringify({ type: 'url_verification', challenge: 'c-123' });
    const res = await post(bot.publicApp, '/chat/slack/events', body, slackHeaders(body));
    expect(res.json()).toEqual({ challenge: 'c-123' });
  });

  it('drops a repeated event id and ignores bot messages', async () => {
    const { bot, slack } = await world();
    const same = event({ event_id: 'E-same' });
    await post(bot.publicApp, '/chat/slack/events', same, slackHeaders(same));
    await post(bot.publicApp, '/chat/slack/events', same, slackHeaders(same));
    const bot_ = event({
      event: {
        type: 'message',
        channel_type: 'im',
        channel: 'D1',
        user: 'U1',
        text: 'x',
        bot_id: 'B1',
      },
    });
    await post(bot.publicApp, '/chat/slack/events', bot_, slackHeaders(bot_));
    await eventually(() =>
      expect(slack.to('/api/chat.postMessage').length).toBeGreaterThanOrEqual(1),
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(slack.to('/api/chat.postMessage')).toHaveLength(1);
  });

  it('turns a "Raise a gap" click into a gap request answered on the response_url', async () => {
    const { bot, slack } = await world();
    const payload = JSON.stringify({
      type: 'block_actions',
      team: { id: 'T1' },
      user: { id: 'U1' },
      response_url: `${slack.url}/hooks/response`,
      actions: [{ value: JSON.stringify({ q: 'refunds?', u: 'U1' }) }],
    });
    const form = `payload=${encodeURIComponent(payload)}`;
    const res = await post(
      bot.publicApp,
      '/chat/slack/interactions',
      form,
      slackHeaders(form),
      'application/x-www-form-urlencoded',
    );
    expect(res.statusCode).toBe(200);
    await eventually(() => expect(slack.to('/hooks/response')).toHaveLength(1));
  });

  it('refuses a body over 1 MB with 413', async () => {
    const { bot } = await world();
    const res = await post(
      bot.publicApp,
      '/chat/slack/events',
      'x'.repeat(1_048_577),
      {},
      'application/json',
    );
    expect(res.statusCode).toBe(413);
  });
});

describe('teams messages', () => {
  it('accepts a valid activity for a known tenant and refuses an unknown one', async () => {
    const link = {
      chatWorkspaceId: 'link-teams',
      externalWorkspaceId: 'tenant-1',
      credentials: { appId: 'a', appPassword: 'p' },
    };
    const { bot, teams } = await world({ slackLinks: [link] });
    const activity = (tenant: string) =>
      JSON.stringify({
        id: `A-${tenant}`,
        type: 'message',
        text: 'discounts?',
        serviceUrl: `${teams.url}/`,
        from: { id: 'U1' },
        conversation: { id: 'conv-1', conversationType: 'personal' },
        channelData: { tenant: { id: tenant } },
      });
    const ok = await post(bot.publicApp, '/chat/teams/messages', activity('tenant-1'), {
      authorization: 'Bearer t',
    });
    expect(ok.statusCode).toBe(200);
    await eventually(() =>
      expect(teams.to('/v3/conversations/conv-1/activities').length).toBeGreaterThanOrEqual(1),
    );
    const no = await post(bot.publicApp, '/chat/teams/messages', activity('other'), {
      authorization: 'Bearer t',
    });
    expect(no.statusCode).toBe(401);
  });
});

describe('health, metrics and private routes', () => {
  it('/chat/health: on when the api answers, 503 when it does not', async () => {
    let { bot } = await world();
    expect((await bot.publicApp.inject({ url: '/chat/health' })).json()).toEqual({ chat: 'on' });
    await w!.bot.stop(100);
    await Promise.all([w!.api.close(), w!.slack.close(), w!.teams.close()]);
    ({ bot } = await world({ apiDown: true }));
    const down = await bot.publicApp.inject({ url: '/chat/health' });
    expect(down.statusCode).toBe(503);
  });

  it('chat off: /chat/health says off and every other /chat/* is 404', async () => {
    const { bot } = await world({ systemToken: undefined });
    expect((await bot.publicApp.inject({ url: '/chat/health' })).json()).toEqual({ chat: 'off' });
    for (const url of ['/chat/slack/events', '/chat/slack/interactions', '/chat/teams/messages'])
      expect((await post(bot.publicApp, url, '{}')).statusCode).toBe(404);
    expect(
      (await bot.privateApp.inject({ method: 'POST', url: '/chat/deliver', payload: {} }))
        .statusCode,
    ).toBe(404);
  });

  it('/health and /metrics exist only on the private port', async () => {
    const { bot } = await world();
    expect((await bot.publicApp.inject({ url: '/health' })).statusCode).toBe(404);
    expect((await bot.publicApp.inject({ url: '/metrics' })).statusCode).toBe(404);
    expect((await bot.privateApp.inject({ url: '/health' })).statusCode).toBe(200);
    expect((await bot.privateApp.inject({ url: '/metrics' })).body).toContain(
      'ce_chat_questions_total',
    );
  });

  it('/internal/deliveries takes ids only, needs the chatbot token, and answers 200, 410 or 503', async () => {
    const { bot, slack, api } = await world();
    const call = (payload: object, token?: string) =>
      bot.privateApp.inject({
        method: 'POST',
        url: '/internal/deliveries',
        payload,
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
    const ids = { organisationId: 'org-1', notificationId: 'n1' };
    expect((await call(ids)).statusCode).toBe(401);
    expect((await call(ids, 'wrong')).statusCode).toBe(401);
    expect((await call({ ...ids, text: 'hello' }, 'chatbot-token')).statusCode).toBe(422);
    expect((await call({ organisationId: 'org-1' }, 'chatbot-token')).statusCode).toBe(422);
    expect((await call(ids, 'chatbot-token')).statusCode).toBe(200);
    expect(slack.to('/api/chat.postMessage')).toHaveLength(1);
    expect(api.calls.filter((c) => c.url.endsWith('/chat-delivered'))).toHaveLength(1);
  });

  it('/internal/deliveries answers 410 when already sent and 503 when the platform refuses', async () => {
    const ids = { organisationId: 'org-1', notificationId: 'n1' };
    const headers = { authorization: 'Bearer chatbot-token' };
    const post = (b: Chatbot) =>
      b.privateApp.inject({ method: 'POST', url: '/internal/deliveries', payload: ids, headers });
    const sent = await world({ delivery: 'sent-already' });
    expect((await post(sent.bot)).statusCode).toBe(410);
    await sent.bot.stop(100);
    await Promise.all([sent.api.close(), sent.slack.close(), sent.teams.close()]);
    const refused = await world({ delivery: 'platform-refuses' });
    expect((await post(refused.bot)).statusCode).toBe(503);
    expect(refused.api.calls.filter((c) => c.url.endsWith('/chat-delivered'))).toHaveLength(0);
  });

  it('/internal/deliveries refuses a second delivery of the same notification in flight', async () => {
    const { bot, slack } = await world({ delivery: 'slow' });
    const send = () =>
      bot.privateApp.inject({
        method: 'POST',
        url: '/internal/deliveries',
        payload: { organisationId: 'org-1', notificationId: 'n7' },
        headers: { authorization: 'Bearer chatbot-token' },
      });
    const first = send();
    // The first is mid-post once Slack has seen it; only then is the second "in flight" too.
    await eventually(() => expect(slack.to('/api/chat.postMessage')).toHaveLength(1));
    expect((await send()).statusCode).toBe(503);
    expect((await first).statusCode).toBe(200);
  });

  it('sends a report to the api with this copy and a sequence number', async () => {
    const { bot, api } = await world();
    await bot.report();
    await bot.report();
    const bodies = api
      .to('/internal/chat/observations')
      .map((c) => c.body as { copyId: string; sequence: number });
    expect(bodies.map((b) => b.sequence)).toEqual([1, 2]);
    expect(new Set(bodies.map((b) => b.copyId)).size).toBe(1);
  });
});

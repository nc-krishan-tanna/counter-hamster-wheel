import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseKeyring } from '@ce/db/ai-key-seal';
import { refused, type PlatformChecker } from '../../src/chat/platform-check.ts';
import { SYSTEM_TOKENS, u2Api, type U2Api } from '../http/u2-harness.ts';

const GOOD = { botToken: 'xoxb-good', signingSecret: 'sign-secret' };
const checker: PlatformChecker = {
  async checkSlack(c) {
    if (c.botToken !== 'xoxb-good')
      throw refused('credentials.botToken', 'Slack refused this bot token.');
    return { workspaceId: 'T-ACME', name: 'Acme Slack' };
  },
  async checkTeams() {
    return { tenantId: 'tenant-1' } as never;
  },
};

/** Step 11 (functional spec routes; NFR5, NFR9, NFR14): chat apps for Admins, internal routes for the chatbot. */
describe('chat routes', () => {
  let f: U2Api;
  let admin: string;
  let contributor: string;
  beforeAll(async () => {
    f = await u2Api({
      chat: { checker, keyring: parseKeyring(`1:${randomBytes(32).toString('base64')}`) },
    });
    admin = await f.ownerCookie('acme');
    contributor = await f.signIn('acme', f.s.acme.contributorEmail, f.s.acme.contributorPassword);
  });
  beforeEach(async () => {
    await f.su(`DELETE FROM chat_identity_links`);
    await f.su(`DELETE FROM chat_workspace_links`);
  });
  afterAll(() => f.close());

  const asAdmin = (method: string, url: string, body?: unknown) =>
    f.call({
      method: method as 'GET',
      url,
      cookie: admin,
      ...(body !== undefined ? { body } : {}),
    });
  const internal = (
    method: string,
    url: string,
    o: { org?: string; body?: unknown; token?: string | null } = {},
  ) =>
    f.call({
      method: method as 'GET',
      url,
      host: 'api',
      ...(o.token === null ? {} : { token: o.token ?? SYSTEM_TOKENS.chatbot }),
      headers: o.org ? { 'x-organisation-id': o.org } : {},
      ...(o.body !== undefined ? { body: o.body } : {}),
    });

  const connect = async () => {
    const res = await asAdmin('POST', '/v1/chat-workspaces', {
      platform: 'slack',
      credentials: GOOD,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().chatWorkspace as { chatWorkspaceLinkId: string };
  };

  it('Admins connect, list, replace keys and remove; the keys are never in an answer', async () => {
    const link = await connect();
    expect(
      JSON.stringify(await asAdmin('GET', '/v1/chat-workspaces').then((r) => r.json())),
    ).not.toContain('xoxb-good');
    const list = (await asAdmin('GET', '/v1/chat-workspaces')).json().chatWorkspaces;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      platform: 'slack',
      status: 'active',
      credentialFieldsSet: ['botToken', 'signingSecret'],
    });
    const again = await asAdmin('POST', '/v1/chat-workspaces', {
      platform: 'slack',
      credentials: GOOD,
    });
    expect(again.statusCode).toBe(200);
    const put = await asAdmin(
      'PUT',
      `/v1/chat-workspaces/${link.chatWorkspaceLinkId}/credentials`,
      GOOD,
    );
    expect(put.statusCode).toBe(200);
    expect(JSON.stringify(put.json())).not.toContain('sign-secret');
    expect(
      (await asAdmin('DELETE', `/v1/chat-workspaces/${link.chatWorkspaceLinkId}`)).statusCode,
    ).toBe(204);
    expect((await asAdmin('GET', '/v1/chat-workspaces')).json().chatWorkspaces).toEqual([]);
  });

  it("refuses a replacement without the platform's full key set or with another platform's fields (R-01)", async () => {
    const link = await connect();
    const url = `/v1/chat-workspaces/${link.chatWorkspaceLinkId}/credentials`;
    const partial = await asAdmin('PUT', url, { botToken: 'xoxb-good' });
    expect(partial.statusCode).toBe(422);
    expect(JSON.stringify(partial.json().errors)).toContain('credentials.signingSecret');
    const empty = await asAdmin('PUT', url, { botToken: 'xoxb-good', signingSecret: '' });
    expect(empty.statusCode).toBe(422);
    const foreign = await asAdmin('PUT', url, { ...GOOD, appId: 'a', appPassword: 'p' });
    expect(foreign.statusCode).toBe(422);
    // The stored keys are untouched: the link still shows both fields.
    const list = (await asAdmin('GET', '/v1/chat-workspaces')).json().chatWorkspaces;
    expect(list[0].credentialFieldsSet).toEqual(['botToken', 'signingSecret']);
  });

  it('refuses keys the platform refuses, naming the field, and stores nothing', async () => {
    const res = await asAdmin('POST', '/v1/chat-workspaces', {
      platform: 'slack',
      credentials: { botToken: 'wrong', signingSecret: 's' },
    });
    expect(res.statusCode).toBe(422);
    expect(JSON.stringify(res.json().errors)).toContain('credentials.botToken');
    expect((await asAdmin('GET', '/v1/chat-workspaces')).json().chatWorkspaces).toEqual([]);
  });

  it('refuses everyone but Admins, and bodies that do not fit', async () => {
    for (const [method, url, body] of [
      ['GET', '/v1/chat-workspaces', undefined],
      ['POST', '/v1/chat-workspaces', { platform: 'slack', credentials: GOOD }],
    ] as const)
      expect(
        (await f.call({ method, url, cookie: contributor, ...(body ? { body } : {}) })).statusCode,
      ).toBe(403);
    expect(
      (
        await asAdmin('POST', '/v1/chat-workspaces', {
          platform: 'slack',
          externalWorkspaceId: 'T1',
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await asAdmin('POST', '/v1/chat-workspaces', {
          platform: 'slack',
          credentials: { ...GOOD, extra: 1 },
        })
      ).statusCode,
    ).toBe(422);
  });

  describe('internal routes', () => {
    it('look up keys by address with the chatbot token only', async () => {
      await connect();
      const ok = await internal(
        'GET',
        '/internal/chat/organisations/by-address/acme.localhost?platform=slack',
      );
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({
        organisationId: f.s.acme.organisationId,
        links: [{ externalWorkspaceId: 'T-ACME', credentials: GOOD }],
      });
      const bare = await internal(
        'GET',
        '/internal/chat/organisations/by-address/acme?platform=slack',
      );
      expect(bare.statusCode).toBe(200);
      expect(
        (await internal('GET', '/internal/chat/organisations/by-address/ghost?platform=slack'))
          .statusCode,
      ).toBe(404);
      expect(
        (await internal('GET', '/internal/chat/organisations/by-address/acme?platform=nope'))
          .statusCode,
      ).toBe(422);
    });

    it('refuse the worker token, a missing token and the public address', async () => {
      await connect();
      const url = '/internal/chat/organisations/by-address/acme?platform=slack';
      expect((await internal('GET', url, { token: SYSTEM_TOKENS.worker })).statusCode).toBe(401);
      expect((await internal('GET', url, { token: null })).statusCode).toBe(401);
      expect((await f.call({ url, token: SYSTEM_TOKENS.chatbot })).statusCode).toBe(404);
      expect(
        (
          await internal('POST', '/internal/chat/observations', {
            token: SYSTEM_TOKENS.worker,
            body: {},
          })
        ).statusCode,
      ).toBe(401);
    });

    it('record an identity and report whether the email needs reading', async () => {
      await connect();
      const org = f.s.acme.organisationId;
      const body = { platform: 'slack', externalWorkspaceId: 'T-ACME', externalUserId: 'U1' };
      expect((await internal('POST', '/internal/chat/identities', { org, body })).json()).toEqual({
        needsRefresh: true,
      });
      const filled = await internal('POST', '/internal/chat/identities', {
        org,
        body: { ...body, email: f.s.acme.contributorEmail, dmReference: { channelId: 'D1' } },
      });
      expect(filled.json()).toEqual({ needsRefresh: false });
      expect((await internal('POST', '/internal/chat/identities', { org, body })).json()).toEqual({
        needsRefresh: false,
      });
      expect(
        (await internal('POST', '/internal/chat/identities', { org, body: { ...body, extra: 1 } }))
          .statusCode,
      ).toBe(422);
      expect((await internal('POST', '/internal/chat/identities', { body })).statusCode).toBe(404);
    });

    it('take health updates, tell Admins once on failing, and accept reports', async () => {
      const link = await connect();
      const org = f.s.acme.organisationId;
      const url = `/internal/chat/workspaces/${link.chatWorkspaceLinkId}/health`;
      expect((await internal('POST', url, { org, body: { status: 'failing' } })).statusCode).toBe(
        204,
      );
      expect((await asAdmin('GET', '/v1/chat-workspaces')).json().chatWorkspaces[0].status).toBe(
        'failing',
      );
      expect((await internal('POST', url, { org, body: { status: 'nope' } })).statusCode).toBe(422);
      const report = {
        copyId: 'c1',
        sequence: 1,
        questions: 1,
        errors: 0,
        stepOneTotal: 1,
        stepOneSlow: 0,
        refusals: 0,
        lookupRefusals: 0,
        lookupNotFound: 0,
        deliveries: 0,
        deliveryFailures: 0,
      };
      expect(
        (await internal('POST', '/internal/chat/observations', { body: report })).statusCode,
      ).toBe(204);
      expect(
        (
          await internal('POST', '/internal/chat/observations', {
            body: { ...report, sequence: 2, bogus: 1 },
          })
        ).statusCode,
      ).toBe(422);
    });
  });

  it('preferences carry the chat switch and say whether chat is on', async () => {
    const res = await f.call({ url: '/v1/notification-preferences', cookie: contributor });
    expect(res.statusCode).toBe(200);
    expect(res.json().chatAvailable).toBe(true);
    expect(res.json().preferences[0]).toHaveProperty('chat');
    const kind = res.json().preferences[0].kind as string;
    const put = await f.call({
      method: 'PUT',
      url: '/v1/notification-preferences',
      cookie: contributor,
      body: { preferences: [{ kind, chat: false }] },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().preferences.find((p: { kind: string }) => p.kind === kind)).toMatchObject({
      chat: false,
      email: true,
    });
  });
});

import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseKeyring } from '../../src/ai-gateway/seal.ts';
import { linkWorkspace, recordChatIdentity } from '../../src/identity/index.ts';
import { insertApprovedItem, type ItemFixture } from '../../../test/fixtures.ts';
import { startStubProvider, type StubProvider } from '../../../test/stub-model-provider.ts';
import { SYSTEM_TOKENS, u2Api, type U2Api } from '../http/u2-harness.ts';
import { saveModel, u14Replies } from './api-helpers.ts';

/**
 * C1 `query`, conversation, life-summary and `/settings/ask` routes (plan Step 23; NFR5.1 to NFR5.8;
 * AC3.6.1, AC4.1.1, AC4.5.1).
 */
describe('knowledge query routes', () => {
  let f: U2Api;
  let stub: StubProvider;
  let admin: string;
  let globexAdmin: string;
  let contributor: string;
  let rule: ItemFixture;

  beforeAll(async () => {
    stub = await startStubProvider();
    stub.respond = u14Replies;
    f = await u2Api({
      ai: {
        keyring: parseKeyring(`1:${randomBytes(32).toString('base64')}`),
        providerBaseURL: { anthropic: `${stub.url}/v1` },
      },
    });
    admin = await f.ownerCookie('acme');
    globexAdmin = await f.ownerCookie('globex');
    contributor = await f.signIn('acme', f.s.acme.contributorEmail, f.s.acme.contributorPassword);
    await saveModel(f, admin);
    rule = await insertApprovedItem(f.t, f.s.acme, {
      title: 'Refund rule',
      content: 'Refunds are paid within 30 days.',
    });
    await linkWorkspace(f.deps, f.admin, { platform: 'slack', externalWorkspaceId: 'T-A' });
    await recordChatIdentity(f.deps, f.s.acme.organisationId, {
      platform: 'slack',
      externalWorkspaceId: 'T-A',
      externalUserId: 'U1',
      email: f.s.acme.contributorEmail,
    });
  });
  afterAll(async () => {
    await f.close();
    await stub.close();
  });
  beforeEach(async () => {
    await f.su('DELETE FROM rate_limit_counters');
    await f.su('DELETE FROM conversations');
    await f.su('DELETE FROM ask_settings');
  });

  type As = { cookie?: string; token?: string; org?: 'acme' | 'globex' };
  const req = (method: string, url: string, as: As = { cookie: contributor }, body?: unknown) =>
    f.call({ method, url, ...as, ...(body === undefined ? {} : { body }) });
  const asChat = (method: string, url: string, acting: string, body?: unknown) =>
    f.call({
      method,
      url,
      host: 'api:3000',
      token: SYSTEM_TOKENS.chatbot,
      headers: { 'x-organisation-id': f.s.acme.organisationId, 'x-acting-chat-identity': acting },
      ...(body === undefined ? {} : { body }),
    });
  const agent = () => ({ token: f.s.acme.agent.token });

  it('GET /v1/query/search returns labelled results and validates q and limit (BR2.2, NFR5.8)', async () => {
    const res = await req('GET', '/v1/query/search?q=refund', agent());
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().results).toEqual([
      expect.objectContaining({
        itemId: rule.itemId,
        title: 'Refund rule',
        freshness: 'fresh',
        pendingChange: false,
        url: expect.stringContaining(`/#/items/${rule.itemId}`),
        owners: [expect.objectContaining({ ref_id: expect.any(String), name: expect.any(String) })],
      }),
    ]);
    for (const q of ['q=', `q=${'x'.repeat(501)}`, 'q=refund&limit=0', 'q=refund&limit=51'])
      expect((await req('GET', `/v1/query/search?${q}`, agent())).statusCode).toBe(422);
  });

  it('POST /v1/query/answers answers with citations and refuses a bad question with 422 (AC4.1.1, NFR5.8)', async () => {
    const res = await req('POST', '/v1/query/answers', agent(), { question: 'refund' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      status: 'answered',
      aiGenerated: true,
      citations: [{ itemId: rule.itemId, status: 'approved', usedVersion: 'approved' }],
    });
    for (const body of [
      { question: '' },
      { question: 'x'.repeat(2_001) },
      { question: 'ok', extra: 1 },
    ]) {
      const bad = await req('POST', '/v1/query/answers', agent(), body);
      expect(bad.statusCode).toBe(422);
      expect(bad.json().code).toBe('validation-failed');
    }
  });

  it('a matched chat identity gets an answer; an unmatched one gets 403 (NFR5.2)', async () => {
    const ok = await asChat('POST', '/v1/query/answers', 'slack:T-A:U1', { question: 'refund' });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().status).toBe('answered');
    const no = await asChat('POST', '/v1/query/answers', 'slack:T-A:U-unknown', {
      question: 'refund',
    });
    expect(no.statusCode).toBe(403);
  });

  it('conversations: a person starts, reads, lists, adds to and deletes their own (AC3.6.1)', async () => {
    const made = await req('POST', '/v1/conversations', undefined, { text: 'refund?' });
    expect(made.statusCode, made.body).toBe(201);
    const { conversation, messages } = made.json();
    expect(messages.map((m: { kind: string }) => m.kind)).toEqual(['question', 'answer']);
    const id = conversation.conversationId as string;
    const more = await req('POST', `/v1/conversations/${id}/messages`, undefined, {
      text: 'more?',
    });
    expect(more.statusCode, more.body).toBe(201);
    expect((await req('GET', `/v1/conversations/${id}`)).json().messages).toHaveLength(4);
    expect(
      (await req('GET', '/v1/conversations'))
        .json()
        .conversations.map((c: { conversationId: string }) => c.conversationId),
    ).toEqual([id]);
    expect((await req('DELETE', `/v1/conversations/${id}`)).statusCode).toBe(204);
    expect((await req('GET', `/v1/conversations/${id}`)).statusCode).toBe(404);
  });

  it('conversations: 403 for service accounts and chat identities, 404 for another person, organisation or an expired one (NFR5.3)', async () => {
    expect((await req('POST', '/v1/conversations', agent(), { text: 'hi?' })).statusCode).toBe(403);
    expect(
      (await asChat('POST', '/v1/conversations', 'slack:T-A:U1', { text: 'hi?' })).statusCode,
    ).toBe(403);
    const id = (await req('POST', '/v1/conversations', undefined, { text: 'refund?' })).json()
      .conversation.conversationId as string;
    expect((await req('GET', `/v1/conversations/${id}`, { cookie: admin })).statusCode).toBe(404);
    expect(
      (await req('GET', `/v1/conversations/${id}`, { cookie: globexAdmin, org: 'globex' }))
        .statusCode,
    ).toBe(404);
    expect((await req('GET', '/v1/conversations/not-an-id')).statusCode).toBe(404);
    await f.su(`UPDATE conversations SET last_message_at = now() - interval '8 days'`);
    expect((await req('GET', `/v1/conversations/${id}`)).statusCode).toBe(404);
  });

  it('/v1/settings/ask is Admin-only and refuses 0 and 91 (NFR5.5)', async () => {
    expect((await req('GET', '/v1/settings/ask', { cookie: admin })).json()).toEqual({
      conversationRetentionDays: 7,
      updatedBy: null,
      updatedAt: null,
    });
    expect((await req('GET', '/v1/settings/ask')).statusCode).toBe(403);
    expect(
      (await req('PUT', '/v1/settings/ask', undefined, { conversationRetentionDays: 3 }))
        .statusCode,
    ).toBe(403);
    for (const days of [0, 91])
      expect(
        (
          await req(
            'PUT',
            '/v1/settings/ask',
            { cookie: admin },
            { conversationRetentionDays: days },
          )
        ).statusCode,
      ).toBe(422);
    const saved = await req(
      'PUT',
      '/v1/settings/ask',
      { cookie: admin },
      {
        conversationRetentionDays: 30,
      },
    );
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toMatchObject({
      conversationRetentionDays: 30,
      updatedBy: f.s.acme.ownerId,
    });
  });

  it('GET /v1/items/{itemId}/life-summary returns the C1 shape; another organisation is 404 (AC4.5.1)', async () => {
    const res = await req('GET', `/v1/items/${rule.itemId}/life-summary`, agent());
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      status: 'ok',
      overview: 'A rule.',
      aiGenerated: true,
      generatedAt: expect.any(String),
      entries: [expect.objectContaining({ versionNumber: 1, kind: 'created', text: 'Created.' })],
    });
    expect(
      (
        await req('GET', `/v1/items/${rule.itemId}/life-summary`, {
          cookie: globexAdmin,
          org: 'globex',
        })
      ).statusCode,
    ).toBe(404);
  });

  it('the 61st answer or conversation message in a minute is 429 with Retry-After; search is not counted (NFR5.7)', async () => {
    const id = (await req('POST', '/v1/conversations', undefined, { text: 'refund?' })).json()
      .conversation.conversationId as string;
    for (let i = 0; i < 59; i += 1)
      expect(
        (await req('POST', '/v1/query/answers', agent(), { question: 'nothing matches zz' }))
          .statusCode,
      ).toBe(200);
    const limited = await req('POST', `/v1/conversations/${id}/messages`, undefined, {
      text: 'more?',
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    expect((await req('POST', '/v1/query/answers', agent(), { question: 'x' })).statusCode).toBe(
      429,
    );
    expect((await req('GET', '/v1/query/search?q=refund', agent())).statusCode).toBe(200);
  }, 60_000);
});

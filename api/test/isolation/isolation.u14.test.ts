import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseKeyring } from '../../src/ai-gateway/seal.ts';
import { createConversationExpiry } from '../../src/query/index.ts';
import { insertApprovedItem, type ItemFixture } from '../../../test/fixtures.ts';
import { startStubProvider, type StubProvider } from '../../../test/stub-model-provider.ts';
import { u2Api, type U2Api } from '../http/u2-harness.ts';
import { saveModel, u14Replies } from '../query/api-helpers.ts';

/**
 * NFR14.1 (BR1.1, BR5.2): every U14 route, table and job act as organisation B (Globex) on the
 * knowledge and conversations of organisation A (Acme), and get nothing back and change nothing.
 */
describe('U14 organisations kept apart', () => {
  let f: U2Api;
  let stub: StubProvider;
  let globex: string;
  let acme: string;
  let rule: ItemFixture;
  let conversationId: string;
  let impactId: string;
  let before: unknown;

  beforeAll(async () => {
    stub = await startStubProvider();
    stub.respond = u14Replies;
    f = await u2Api({
      ai: {
        keyring: parseKeyring(`1:${randomBytes(32).toString('base64')}`),
        providerBaseURL: { anthropic: `${stub.url}/v1` },
      },
    });
    globex = await f.ownerCookie('globex');
    acme = await f.signIn('acme', f.s.acme.contributorEmail, f.s.acme.contributorPassword);
    await saveModel(f, await f.ownerCookie('acme'));
    await saveModel(f, globex, 'globex');
    rule = await insertApprovedItem(f.t, f.s.acme, { title: 'Acme zeppelin rule' });
    const made = await f.call({
      method: 'POST',
      url: '/v1/conversations',
      cookie: acme,
      body: { text: 'zeppelin?' },
    });
    expect(made.statusCode, made.body).toBe(201);
    conversationId = made.json().conversation.conversationId;
    // An impact message to aim a draft at (as a described change would leave).
    const { rows } = await f.su(
      `INSERT INTO conversation_messages (conversation_id, organisation_id, position, author, kind, text, proposed_change)
       VALUES ($1, $2, 3, 'engine', 'impact', 'impact', $3) RETURNING message_id`,
      [
        conversationId,
        f.s.acme.organisationId,
        JSON.stringify({
          kind: 'change',
          itemId: rule.itemId,
          changes: { content: 'x' },
          reason: 'r',
        }),
      ],
    );
    impactId = rows[0]!.message_id as string;
    await f.su(
      `INSERT INTO ask_settings (organisation_id, conversation_retention_days) VALUES ($1, 30)`,
      [f.s.acme.organisationId],
    );
    await f.call({ method: 'GET', url: `/v1/items/${rule.itemId}/life-summary`, cookie: acme });
    before = await snapshot();
  });
  afterAll(async () => {
    await f.close();
    await stub.close();
  });

  const snapshot = async () =>
    (
      await f.su(
        `SELECT (SELECT count(*) FROM conversations WHERE organisation_id = $1) AS conversations,
                (SELECT count(*) FROM conversation_messages WHERE organisation_id = $1) AS messages,
                (SELECT max(last_message_at)::text FROM conversations WHERE organisation_id = $1) AS last,
                (SELECT count(*) FROM life_summaries WHERE organisation_id = $1) AS summaries,
                (SELECT conversation_retention_days FROM ask_settings WHERE organisation_id = $1) AS days,
                (SELECT count(*) FROM drafts WHERE organisation_id = $1) AS drafts`,
        [f.s.acme.organisationId],
      )
    ).rows[0];
  const unchanged = async () => expect(await snapshot()).toEqual(before);
  const asGlobex = (method: string, url: string, body?: unknown) =>
    f.call({ method, url, org: 'globex', cookie: globex, ...(body === undefined ? {} : { body }) });
  /** Globex's credential on Acme's address. */
  const crossed = (method: string, url: string, body?: unknown) =>
    f.call({ method, url, org: 'acme', cookie: globex, ...(body === undefined ? {} : { body }) });

  it('isolation: GET /v1/query/search', async () => {
    const res = await asGlobex('GET', '/v1/query/search?q=zeppelin');
    expect(res.json().results).toEqual([]);
    expect((await crossed('GET', '/v1/query/search?q=zeppelin')).statusCode).toBe(404);
  });

  it('isolation: POST /v1/query/answers', async () => {
    const res = await asGlobex('POST', '/v1/query/answers', { question: 'zeppelin' });
    expect(res.json()).toMatchObject({ status: 'no-match', results: [] });
    expect(res.body).not.toContain(rule.itemId);
    expect((await crossed('POST', '/v1/query/answers', { question: 'zeppelin' })).statusCode).toBe(
      404,
    );
    await unchanged();
  });

  it('isolation: GET /v1/conversations', async () => {
    expect((await asGlobex('GET', '/v1/conversations')).json().conversations).toEqual([]);
    expect((await crossed('GET', '/v1/conversations')).statusCode).toBe(404);
  });

  it('isolation: POST /v1/conversations', async () => {
    const res = await asGlobex('POST', '/v1/conversations', { text: 'zeppelin?' });
    expect(res.statusCode).toBe(201);
    expect(res.body).not.toContain(rule.itemId);
    expect((await crossed('POST', '/v1/conversations', { text: 'zeppelin?' })).statusCode).toBe(
      404,
    );
    await unchanged();
  });

  it('isolation: GET /v1/conversations/{conversationId}', async () => {
    expect((await asGlobex('GET', `/v1/conversations/${conversationId}`)).statusCode).toBe(404);
    expect((await crossed('GET', `/v1/conversations/${conversationId}`)).statusCode).toBe(404);
  });

  it('isolation: DELETE /v1/conversations/{conversationId}', async () => {
    expect((await asGlobex('DELETE', `/v1/conversations/${conversationId}`)).statusCode).toBe(404);
    expect((await crossed('DELETE', `/v1/conversations/${conversationId}`)).statusCode).toBe(404);
    await unchanged();
  });

  it('isolation: POST /v1/conversations/{conversationId}/messages', async () => {
    const url = `/v1/conversations/${conversationId}/messages`;
    expect((await asGlobex('POST', url, { text: 'more?' })).statusCode).toBe(404);
    expect(
      (await asGlobex('POST', url, { action: 'create-draft', respondsTo: impactId })).statusCode,
    ).toBe(404);
    expect((await crossed('POST', url, { text: 'more?' })).statusCode).toBe(404);
    await unchanged();
  });

  it('isolation: GET /v1/items/{itemId}/life-summary', async () => {
    expect((await asGlobex('GET', `/v1/items/${rule.itemId}/life-summary`)).statusCode).toBe(404);
    expect((await crossed('GET', `/v1/items/${rule.itemId}/life-summary`)).statusCode).toBe(404);
    await unchanged();
  });

  it('isolation: GET /v1/settings/ask', async () => {
    expect((await asGlobex('GET', '/v1/settings/ask')).json().conversationRetentionDays).toBe(7);
    expect((await crossed('GET', '/v1/settings/ask')).statusCode).toBe(404);
  });

  it('isolation: PUT /v1/settings/ask', async () => {
    const body = { conversationRetentionDays: 1 };
    expect((await asGlobex('PUT', '/v1/settings/ask', body)).statusCode).toBe(200);
    expect((await crossed('PUT', '/v1/settings/ask', body)).statusCode).toBe(404);
    await unchanged();
  });

  it('isolation: job conversation.expire', async () => {
    // Globex's job far in the future: every conversation of its own would be past expiry.
    const far = new Date(Date.now() + 400 * 86_400_000);
    const out = await createConversationExpiry({ db: f.db, now: () => far })({
      organisationId: f.s.globex.organisationId,
      payload: { organisationId: f.s.acme.organisationId, date: '2099-01-01' },
    });
    expect(out.deleted).toBeGreaterThanOrEqual(0);
    await unchanged();
  });

  /** As Globex's own connection: no row of Acme's is seen, and a delete reaches none. */
  const tableIsHidden = async (table: string) => {
    const client = await f.t.pool('ce_api').connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [
        f.s.globex.organisationId,
      ]);
      expect(
        (
          await client.query(`SELECT 1 FROM ${table} WHERE organisation_id = $1`, [
            f.s.acme.organisationId,
          ])
        ).rows,
      ).toEqual([]);
      await client.query(`DELETE FROM ${table}`);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    await unchanged();
  };

  it('isolation: table conversations', () => tableIsHidden('conversations'));
  it('isolation: table conversation_messages', () => tableIsHidden('conversation_messages'));
  it('isolation: table ask_settings', () => tableIsHidden('ask_settings'));
  it('isolation: table life_summaries', () => tableIsHidden('life_summaries'));
});

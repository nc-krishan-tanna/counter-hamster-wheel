import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseKeyring } from '../../src/ai-gateway/seal.ts';
import { insertApprovedItem, type ItemFixture } from '../../../test/fixtures.ts';
import { startStubProvider, type StubProvider } from '../../../test/stub-model-provider.ts';
import { u2Api, type U2Api } from '../http/u2-harness.ts';

/**
 * NFR14.1, NFR5.2 (BR1.2): every U17 route and table act as organisation B (Globex) on a sandbox
 * of organisation A (Acme), and get nothing back and change nothing.
 */
describe('U17 organisations kept apart', () => {
  let f: U2Api;
  let stub: StubProvider;
  let globex: string;
  let acme: string;
  let rule: ItemFixture;
  let sandboxId: string;
  let before: unknown;

  beforeAll(async () => {
    stub = await startStubProvider();
    stub.respond = (prompt) =>
      prompt.includes('"scenario"')
        ? { walkthrough: 'Steps.', citations: [] }
        : { contradictions: [] };
    f = await u2Api({
      ai: {
        keyring: parseKeyring(`1:${randomBytes(32).toString('base64')}`),
        providerBaseURL: { anthropic: `${stub.url}/v1` },
      },
    });
    globex = await f.ownerCookie('globex');
    acme = await f.signIn('acme', f.s.acme.contributorEmail, f.s.acme.contributorPassword);
    rule = await insertApprovedItem(f.t, f.s.acme, { title: 'Acme zeppelin rule' });
    const made = await f.call({
      method: 'POST',
      url: '/v1/sandboxes',
      cookie: acme,
      body: {
        changes: [
          {
            action: 'update',
            itemId: rule.itemId,
            typeKey: 'glossary-term',
            title: 'Acme zeppelin rule',
          },
        ],
      },
    });
    expect(made.statusCode, made.body).toBe(201);
    sandboxId = made.json().sandboxId;
    await f.su(
      `INSERT INTO scenario_runs (sandbox_id, organisation_id, process_item_id, prompt, status)
       VALUES ($1, $2, $3, 'p', 'unavailable')`,
      [sandboxId, f.s.acme.organisationId, rule.itemId],
    );
    before = await snapshot();
  });
  afterAll(async () => {
    await f.close();
    await stub.close();
  });

  const snapshot = async () =>
    (
      await f.su(
        `SELECT (SELECT count(*) FROM sandbox_sessions WHERE organisation_id = $1) AS sandboxes,
                (SELECT max(expires_at)::text FROM sandbox_sessions WHERE organisation_id = $1) AS expires,
                (SELECT count(*) FROM scenario_runs WHERE organisation_id = $1) AS runs,
                (SELECT count(*) FROM proposals WHERE organisation_id = $1) AS proposals`,
        [f.s.acme.organisationId],
      )
    ).rows[0];
  const unchanged = async () => expect(await snapshot()).toEqual(before);
  const asGlobex = (url: string, body: unknown, headers: Record<string, string> = {}) =>
    f.call({ method: 'POST', url, org: 'globex', cookie: globex, body, headers });

  it('isolation: POST /v1/sandboxes', async () => {
    // Acme's item is not Globex's: refused, and nothing leaks about it.
    const res = await asGlobex('/v1/sandboxes', {
      changes: [{ action: 'update', itemId: rule.itemId, typeKey: 'glossary-term', title: 'x' }],
    });
    expect(res.statusCode).toBe(422);
    expect(res.body).not.toContain('zeppelin');
    // Globex's credential on Acme's address is not found.
    const crossed = await f.call({
      method: 'POST',
      url: '/v1/sandboxes',
      org: 'acme',
      cookie: globex,
      body: { changes: [{ action: 'archive', itemId: rule.itemId, typeKey: 'glossary-term' }] },
    });
    expect(crossed.statusCode).toBe(404);
    await unchanged();
  });

  it('isolation: POST /v1/sandboxes/{sandboxId}/scenarios', async () => {
    const body = { processItemId: rule.itemId, prompt: 'A customer asks.' };
    const res = await asGlobex(`/v1/sandboxes/${sandboxId}/scenarios`, body);
    expect(res.statusCode).toBe(404);
    const crossed = await f.call({
      method: 'POST',
      url: `/v1/sandboxes/${sandboxId}/scenarios`,
      org: 'acme',
      cookie: globex,
      body,
    });
    expect(crossed.statusCode).toBe(404);
    await unchanged();
  });

  it('isolation: POST /v1/sandboxes/{sandboxId}/draft', async () => {
    const headers = { 'idempotency-key': randomUUID() };
    const res = await asGlobex(`/v1/sandboxes/${sandboxId}/draft`, { reason: 'Because' }, headers);
    expect(res.statusCode).toBe(404);
    const crossed = await f.call({
      method: 'POST',
      url: `/v1/sandboxes/${sandboxId}/draft`,
      org: 'acme',
      cookie: globex,
      body: { reason: 'Because' },
      headers,
    });
    expect(crossed.statusCode).toBe(404);
    await unchanged();
  });

  /** As Globex's own connection: no row of Acme's is seen, and a delete reaches none. */
  const tableIsHidden = async (table: 'sandbox_sessions' | 'scenario_runs') => {
    const client = await f.t.pool('ce_api').connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [
        f.s.globex.organisationId,
      ]);
      expect((await client.query(`SELECT 1 FROM ${table}`)).rows).toEqual([]);
      expect((await client.query(`DELETE FROM ${table}`)).rowCount).toBe(0);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    await unchanged();
  };

  it('isolation: table sandbox_sessions', () => tableIsHidden('sandbox_sessions'));
  it('isolation: table scenario_runs', () => tableIsHidden('scenario_runs'));
});

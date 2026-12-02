import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { insertApprovedItem, insertLink, type ItemFixture } from '../../../test/fixtures.ts';
import { u2Api, type U2Api } from '../http/u2-harness.ts';

/**
 * NFR14.1, NFR14.3 (BR6.1): every U5 route and its table act as organisation B (Globex) on
 * organisation A's (Acme) risk settings and items, and get nothing back and change nothing.
 */
describe('U5 organisations kept apart', () => {
  let f: U2Api;
  let globex: string;
  let acmeAdmin: string;
  let rule: ItemFixture;
  let linked: ItemFixture;
  let before: unknown;
  const acmeSettings = {
    mediumAffectedCount: 2,
    highAffectedCount: 3,
    mediumTypes: ['process'],
    highContradictionTypes: ['decision'],
  };

  beforeAll(async () => {
    f = await u2Api();
    globex = await f.ownerCookie('globex');
    acmeAdmin = await f.ownerCookie('acme');
    const saved = await f.call({
      method: 'PUT',
      url: '/v1/settings/risk',
      cookie: acmeAdmin,
      body: acmeSettings,
    });
    expect(saved.statusCode, saved.body).toBe(200);
    rule = await insertApprovedItem(f.t, f.s.acme, { title: 'Acme zeppelin rule' });
    linked = await insertApprovedItem(f.t, f.s.acme, { title: 'Acme zeppelin process' });
    await insertLink(f.t, f.s.acme, rule, linked);
  });
  beforeEach(async () => {
    before = await snapshot();
  });
  afterAll(() => f.close());

  const snapshot = async () =>
    (
      await f.su(
        `SELECT (SELECT row_to_json(r)::text FROM risk_settings r WHERE organisation_id = $1) AS settings,
                (SELECT count(*) FROM admin_activity WHERE organisation_id = $1) AS activity`,
        [f.s.acme.organisationId],
      )
    ).rows[0];
  const unchanged = async () => expect(await snapshot()).toEqual(before);
  const asGlobex = (method: string, url: string, body?: unknown) =>
    f.call({
      method: method as 'GET',
      url,
      org: 'globex',
      cookie: globex,
      ...(body !== undefined ? { body } : {}),
    });

  it('isolation: POST /v1/assessments', async () => {
    const res = await asGlobex('POST', '/v1/assessments', {
      changes: [
        {
          action: 'update',
          itemId: rule.itemId,
          typeKey: 'glossary-term',
          title: 'Acme zeppelin rule',
          links: [linked.itemId],
        },
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      directlyAffected: [],
      oneLinkFurther: [],
      contradictions: [],
    });
    expect(res.body).not.toContain(rule.itemId.slice(0, 8));
    expect(res.body).not.toContain(linked.itemId);
    // Globex's address with Acme's credential is not found.
    const crossed = await f.call({
      method: 'POST',
      url: '/v1/assessments',
      org: 'acme',
      cookie: globex,
      body: { changes: [{ action: 'archive', itemId: rule.itemId, typeKey: 'glossary-term' }] },
    });
    expect(crossed.statusCode).toBe(404);
    await unchanged();
  });

  it('isolation: GET /v1/settings/risk', async () => {
    const res = await asGlobex('GET', '/v1/settings/risk');
    expect(res.json()).toEqual({
      mediumAffectedCount: 5,
      highAffectedCount: 15,
      mediumTypes: ['business-rule-or-policy', 'decision', 'context'],
      highContradictionTypes: ['business-rule-or-policy', 'decision'],
    });
    expect(
      (await f.call({ url: '/v1/settings/risk', org: 'acme', cookie: globex })).statusCode,
    ).toBe(404);
    await unchanged();
  });

  it('isolation: PUT /v1/settings/risk', async () => {
    const res = await asGlobex('PUT', '/v1/settings/risk', {
      mediumAffectedCount: 40,
      highAffectedCount: 50,
      mediumTypes: [],
      highContradictionTypes: [],
    });
    expect(res.statusCode).toBe(200);
    expect(
      (
        await f.call({
          method: 'PUT',
          url: '/v1/settings/risk',
          org: 'acme',
          cookie: globex,
          body: acmeSettings,
        })
      ).statusCode,
    ).toBe(404);
    await unchanged();
    await f.su('DELETE FROM risk_settings WHERE organisation_id = $1', [f.s.globex.organisationId]);
  });

  it('isolation: table risk_settings', async () => {
    const client = await f.t.pool('ce_api').connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [
        f.s.globex.organisationId,
      ]);
      expect((await client.query('SELECT 1 FROM risk_settings')).rows).toEqual([]);
      expect(
        (await client.query('UPDATE risk_settings SET organisation_id = organisation_id')).rowCount,
      ).toBe(0);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    await unchanged();
  });
});

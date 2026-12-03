import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Notify } from '../../src/deps.ts';
import { handleUserDeactivated } from '../../src/knowledge-graph/index.ts';
import { u3Api, type U3Api } from '../http/u3-harness.ts';

/** The handler's isolation is tested here; the notices themselves are U7's tests. */
const noInboxYet: Notify = { notify: async () => undefined };

/**
 * NFR14.2: every U3 route, MCP tool and job handler acts as organisation B (Globex) on organisation
 * A's (Acme) knowledge, and gets nothing back and changes nothing.
 */
describe('U3 organisations kept apart', () => {
  let f: U3Api;
  let item: { itemId: string };
  let before: unknown;

  const snapshot = async () =>
    (
      await f.t.pool('superuser').query(
        `SELECT (SELECT count(*) FROM item_versions WHERE organisation_id = $1) AS versions,
                (SELECT count(*) FROM links WHERE organisation_id = $1) AS links,
                (SELECT count(*) FROM ownership_changes WHERE organisation_id = $1) AS ownership,
                (SELECT count(*) FROM review_confirmations WHERE organisation_id = $1) AS confirmations,
                (SELECT count(*) FROM item_search WHERE organisation_id = $1) AS search,
                (SELECT string_agg(status, ',' ORDER BY item_id) FROM items WHERE organisation_id = $1) AS statuses`,
        [f.s.acme.organisationId],
      )
    ).rows[0];
  const asGlobex = (url: string) => f.get('globex', url);
  const json = (r: { json: () => unknown }) => JSON.stringify(r.json());

  beforeAll(async () => {
    f = await u3Api();
    const other = await f.create('acme', { title: 'Acme secret ledger', content: 'acme-only' });
    item = await f.create('acme', {
      title: 'Acme secret policy',
      addLinks: [{ toItemId: other.itemId, linkType: 'depends-on' }],
    });
    await f.t.pool('superuser').query(
      `INSERT INTO item_types (organisation_id, type_key, version, name, built_in, fields, proposal_id, approved_by, approved_at)
       VALUES ($1, 'acme-only-type', 1, 'Acme only', false, '[]', $2, $3, now());
       `,
      [f.s.acme.organisationId, randomUUID(), f.s.acme.ownerId],
    );
    await f.t.pool('superuser').query(
      `INSERT INTO link_types (organisation_id, link_type_key, version, name, built_in, proposal_id, approved_by, approved_at)
       VALUES ($1, 'acme-only-link', 1, 'Acme only', false, $2, $3, now())`,
      [f.s.acme.organisationId, randomUUID(), f.s.acme.ownerId],
    );
  });
  beforeEach(async () => {
    before = await snapshot();
  });
  afterAll(() => f.close());

  it('isolation: GET /v1/items', async () => {
    expect(json(await asGlobex('/v1/items'))).not.toContain(item.itemId);
  });
  it('isolation: GET /v1/items/{itemId}', async () => {
    expect((await asGlobex(`/v1/items/${item.itemId}`)).statusCode).toBe(404);
  });
  it('isolation: GET /v1/items/{itemId}/versions', async () => {
    expect((await asGlobex(`/v1/items/${item.itemId}/versions`)).statusCode).toBe(404);
  });
  it('isolation: GET /v1/items/{itemId}/links', async () => {
    expect((await asGlobex(`/v1/items/${item.itemId}/links?depth=2`)).statusCode).toBe(404);
  });
  it('isolation: GET /v1/graph', async () => {
    const r = await asGlobex('/v1/graph');
    expect(json(r)).not.toContain(item.itemId);
    expect(json(r)).not.toContain('Acme secret');
  });
  it('isolation: GET /v1/item-types', async () => {
    expect(json(await asGlobex('/v1/item-types'))).not.toContain('acme-only-type');
  });
  it('isolation: GET /v1/link-types', async () => {
    expect(json(await asGlobex('/v1/link-types'))).not.toContain('acme-only-link');
  });
  it('isolation: GET /v1/query/search', async () => {
    expect((await asGlobex('/v1/query/search?q=secret')).json().results).toEqual([]);
  });
  it('isolation: tool get_item_links', async () => {
    const r = await f.tool('globex', f.s.globex.agent.token, 'get_item_links', {
      itemId: item.itemId,
      depth: 2,
    });
    expect(r.isError).toBe(true);
    expect(r.result).toMatchObject({ code: 'not-found' });
  });
  it('isolation: handler user.deactivated (U3)', async () => {
    await f.t
      .pool('superuser')
      .query(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [f.s.acme.ownerId]);
    try {
      await handleUserDeactivated(
        { db: f.db, notify: noInboxYet },
        { organisationId: f.s.globex.organisationId, payload: { userId: f.s.acme.ownerId } },
      );
    } finally {
      await f.t
        .pool('superuser')
        .query(`UPDATE "user" SET status = 'active' WHERE id = $1`, [f.s.acme.ownerId]);
    }
    expect(await snapshot()).toEqual(before);
  });
  it('changed nothing of organisation A through any of the reads above', async () => {
    expect(await snapshot()).toEqual(before);
  });
});

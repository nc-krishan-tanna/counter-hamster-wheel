import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { u3Api, type U3Api } from './u3-harness.ts';

/** W2, W3 over HTTP (C1): items, versions with before/after, and links. */
describe('item routes (U3)', () => {
  let f: U3Api;
  let rule: { itemId: string };
  let other: { itemId: string };
  let gone: { itemId: string };
  let readerCookie: string;

  beforeAll(async () => {
    f = await u3Api();
    other = await f.create('acme', { title: 'Receipts' });
    gone = await f.create('acme', { title: 'Old policy' });
    rule = await f.create('acme', {
      title: 'Expenses',
      reviewPeriodDays: 30,
      addLinks: [{ toItemId: other.itemId, linkType: 'depends-on' }],
    });
    await f.change('acme', rule.itemId, {
      title: 'Expense claims',
      addLinks: [{ toItemId: gone.itemId, linkType: 'relates-to' }],
    });
    await f.change('acme', gone.itemId, { status: 'archived' });
    await f.t
      .pool('superuser')
      .query(`UPDATE "user" SET role = 'Reader' WHERE id = $1`, [f.s.acme.contributorId]);
    readerCookie = await f.signIn('acme', 'contributor');
  });
  afterAll(() => f.close());

  it('GET /v1/items lists unarchived items only', async () => {
    const ids = (await f.get('acme', '/v1/items'))
      .json()
      .items.map((i: { itemId: string }) => i.itemId);
    expect(ids).toEqual(expect.arrayContaining([rule.itemId, other.itemId]));
    expect(ids).not.toContain(gone.itemId);
  });

  it('GET /v1/items/{id} gives owners, freshness, review period and links with archived ends', async () => {
    const res = await f.get('acme', `/v1/items/${rule.itemId}`, readerCookie);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      title: 'Expense claims',
      unowned: false,
      freshness: 'fresh',
      reviewPeriodDays: 30,
      owners: [{ kind: 'user', refId: f.s.acme.ownerId }],
    });
    expect(
      body.links.outgoing.map((l: { title: string; state: string }) => [l.title, l.state]).sort(),
    ).toEqual([
      ['Old policy', 'archived'],
      ['Receipts', 'active'],
    ]);
  });

  it('GET /v1/items/{id}/versions gives who, when, why and the before/after', async () => {
    const body = (await f.get('acme', `/v1/items/${rule.itemId}/versions`, readerCookie)).json();
    expect(body.versions.map((v: { versionNumber: number }) => v.versionNumber)).toEqual([2, 1]);
    const latest = body.entries[0];
    expect(latest).toMatchObject({ kind: 'version', versionNumber: 2, reason: 'Changed' });
    expect(latest.changes.map((c: { text: string }) => c.text)).toEqual(
      expect.arrayContaining([
        'Title changed from "Expenses" to "Expense claims".',
        'Link "relates-to" to "Old policy" added.',
      ]),
    );
  });

  it('GET /v1/items/{id}/links gives both ends and, at depth 2, one link further', async () => {
    const body = (await f.get('acme', `/v1/items/${other.itemId}/links`)).json();
    expect(body.links).toEqual([
      expect.objectContaining({ itemId: rule.itemId, direction: 'incoming', state: 'active' }),
    ]);
    const deep = (
      await f.get('acme', `/v1/items/${other.itemId}/links?depth=2&includeArchived=true`)
    ).json();
    expect(deep.neighbours.itemIds.sort()).toEqual([rule.itemId, gone.itemId].sort());
  });

  it('refuses a depth other than 1 or 2 and an unknown item', async () => {
    expect((await f.get('acme', `/v1/items/${other.itemId}/links?depth=3`)).statusCode).toBe(422);
    expect(
      (await f.get('acme', '/v1/items/00000000-0000-4000-8000-000000000000/links')).statusCode,
    ).toBe(404);
  });

  it('offers no write or delete of items (NFR9.2)', async () => {
    const res = await f.call({
      method: 'DELETE',
      url: `/v1/items/${rule.itemId}`,
      cookie: f.owner.acme,
    });
    expect(res.statusCode).toBe(404);
  });
});

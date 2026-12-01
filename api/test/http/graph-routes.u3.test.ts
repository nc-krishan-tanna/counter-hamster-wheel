import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { u3Api, type U3Api } from './u3-harness.ts';

/** NFR3.1, BR8.4: GET /v1/graph pages the map at one moment, carried in the cursor. */
describe('graph route', () => {
  let f: U3Api;
  let ids: string[];
  beforeAll(async () => {
    f = await u3Api();
    ids = [];
    for (const title of ['One', 'Two', 'Three'])
      ids.push((await f.create('acme', { title })).itemId);
    await f.change('acme', ids[2]!, { addLinks: [{ toItemId: ids[0]!, linkType: 'relates-to' }] });
  });
  afterAll(() => f.close());

  it('returns a page with the next cursor, and the rest of the map on the next page', async () => {
    const first = (await f.get('acme', '/v1/graph?limit=2')).json();
    expect(first.items.map((i: { itemId: string }) => i.itemId)).toEqual(ids.slice(0, 2));
    expect(first.asOf).toEqual(expect.any(String));
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = (
      await f.get('acme', `/v1/graph?limit=2&cursor=${encodeURIComponent(first.nextCursor)}`)
    ).json();
    expect(second.items.map((i: { itemId: string }) => i.itemId)).toEqual([ids[2]]);
    expect(second.links).toEqual([
      expect.objectContaining({ fromItemId: ids[2], toItemId: ids[0], linkType: 'relates-to' }),
    ]);
    expect(second.asOf).toBe(first.asOf);
    expect(second.nextCursor).toBeNull();
  });

  it('keeps the first page moment: an item approved later is not on the next page', async () => {
    const first = (await f.get('acme', '/v1/graph?limit=2')).json();
    await f.create('acme', { title: 'Four' });
    const second = (
      await f.get('acme', `/v1/graph?limit=2&cursor=${encodeURIComponent(first.nextCursor)}`)
    ).json();
    expect(second.items.map((i: { title: string }) => i.title)).toEqual(['Three']);
  });

  it('reads the map as at a past time', async () => {
    const body = (await f.get('acme', `/v1/graph?asOf=2000-01-01T00:00:00Z`)).json();
    expect(body).toMatchObject({ items: [], links: [], nextCursor: null });
  });

  it('refuses a page over 2,000 items or a bad cursor', async () => {
    expect((await f.get('acme', '/v1/graph?limit=2001')).statusCode).toBe(422);
    expect((await f.get('acme', '/v1/graph?cursor=not-a-cursor')).statusCode).toBe(422);
  });
});

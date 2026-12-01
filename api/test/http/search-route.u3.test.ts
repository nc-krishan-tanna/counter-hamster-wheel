import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { u3Api, type U3Api } from './u3-harness.ts';

/** BR8.2, NFR2.1, NFR5.1: ranked search over approved, unarchived knowledge, readers included. */
describe('search route (U3)', () => {
  let f: U3Api;
  let titled: string;
  let archived: string;
  beforeAll(async () => {
    f = await u3Api();
    titled = (await f.create('acme', { title: 'Travel booking', content: 'Use the portal.' }))
      .itemId;
    await f.create('acme', { title: 'Expenses', content: 'Travel costs need receipts.' });
    archived = (await f.create('acme', { title: 'Old travel rules' })).itemId;
    await f.change('acme', archived, { status: 'archived' });
  });
  afterAll(() => f.close());

  it('ranks a title match first and leaves archived items out', async () => {
    const results = (await f.get('acme', '/v1/query/search?q=travel')).json().results;
    expect(results[0].itemId).toBe(titled);
    expect(results.map((r: { itemId: string }) => r.itemId)).not.toContain(archived);
    expect(results).toHaveLength(2);
  });

  it('lets a Reader search, and an agent through MCP', async () => {
    await f.t
      .pool('superuser')
      .query(`UPDATE "user" SET role = 'Reader' WHERE id = $1`, [f.s.acme.contributorId]);
    const reader = await f.signIn('acme', 'contributor');
    expect((await f.get('acme', '/v1/query/search?q=travel', reader)).statusCode).toBe(200);
    const tool = await f.tool('acme', f.s.acme.agent.token, 'search_knowledge', {
      query: 'portal',
    });
    expect(tool.result).toMatchObject({ results: [{ itemId: titled }] });
  });

  it('finds nothing of another organisation', async () => {
    expect((await f.get('globex', '/v1/query/search?q=travel')).json().results).toEqual([]);
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  deleteSearchRow,
  searchItems,
  writeSearchRow,
} from '../../src/knowledge-graph/repo/search.ts';
import { kgFixture, type KgFixture, type KgItem } from '../kg-fixture.ts';

/** BR8.2, NFR2.1: ranked full-text search over current, unarchived versions. */
describe('search repository', () => {
  let f: KgFixture;
  let titled: KgItem, mentioned: KgItem, archived: KgItem;
  beforeAll(async () => {
    f = await kgFixture();
    titled = await f.item('acme', {
      title: 'Discounts above 20 percent',
      content: 'Ask finance.',
      type: 'business-rule-or-policy',
    });
    mentioned = await f.item('acme', {
      title: 'Sales handbook',
      content: 'Chapter on pricing; see the discounts rule.',
      type: 'process',
    });
    archived = await f.item('acme', { title: 'Old discounts', status: 'archived' });
    await f.item('globex', { title: 'Globex discounts' });
  });
  afterAll(() => f.close());

  const search = (text: string, o: { type?: string } = {}) =>
    f.inOrg('acme', (trx) => searchItems(trx, text, o));

  it('ranks a title match above a content match', async () => {
    const results = await search('discounts');
    expect(results.map((r) => r.itemId)).toEqual([titled.itemId, mentioned.itemId]);
  });

  it('leaves out archived items and other organisations', async () => {
    const ids = (await search('discounts')).map((r) => r.itemId);
    expect(ids).not.toContain(archived.itemId);
    expect((await search('globex')).length).toBe(0);
  });

  it('filters by type and accepts web-search syntax', async () => {
    expect((await search('discounts', { type: 'process' })).map((r) => r.itemId)).toEqual([
      mentioned.itemId,
    ]);
    expect((await search('discounts -pricing')).map((r) => r.itemId)).toEqual([titled.itemId]);
  });

  it('rewrites and deletes an item search row', async () => {
    await f.inOrg('acme', (trx) => deleteSearchRow(trx, titled.itemId));
    expect((await search('discounts')).map((r) => r.itemId)).toEqual([mentioned.itemId]);
    await f.inOrg('acme', (trx) => writeSearchRow(trx, titled.itemId));
    expect((await search('discounts')).map((r) => r.itemId)).toContain(titled.itemId);
  });
});

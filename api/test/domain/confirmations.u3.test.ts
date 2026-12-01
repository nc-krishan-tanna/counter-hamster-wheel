import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KnowledgeGraphReader, KnowledgeGraphWriter } from '../../src/knowledge-graph/index.ts';
import { kgFixture, type KgFixture } from '../kg-fixture.ts';

/** W4b (BR2.5, BR7.2): a "still correct" confirmation resets the review date, no new version. */
describe('still-correct confirmations', () => {
  let f: KgFixture;
  beforeAll(async () => {
    f = await kgFixture();
  });
  afterAll(() => f.close());

  it('records the confirmation and resets the review date without a new version', async () => {
    const item = await f.item('acme', { approvedAt: new Date('2026-01-01T00:00:00Z') });
    const confirmer = (await f.addPerson('acme')).id;
    const c = await f.inOrg('acme', (trx) =>
      KnowledgeGraphWriter.recordConfirmation(trx, { itemId: item.itemId, userId: confirmer }),
    );
    expect(c).toMatchObject({ versionId: item.versionId, confirmedBy: confirmer });
    const { rows } = await f.su(
      `SELECT i.last_reviewed_by, i.last_reviewed_at > now() - interval '1 minute' AS fresh,
              (SELECT count(*)::int FROM item_versions v WHERE v.item_id = i.item_id) AS versions
         FROM items i WHERE i.item_id = $1`,
      [item.itemId],
    );
    expect(rows).toEqual([{ last_reviewed_by: confirmer, fresh: true, versions: 1 }]);
  });

  it('takes a stale item off the stale list', async () => {
    const item = await f.item('acme', {
      approvedAt: new Date('2026-01-01T00:00:00Z'),
      reviewPeriodDays: 30,
    });
    const stale = () => f.inOrg('acme', (trx) => KnowledgeGraphReader.staleItems(trx, new Date()));
    expect((await stale()).map((s) => s.itemId)).toContain(item.itemId);
    await f.inOrg('acme', (trx) =>
      KnowledgeGraphWriter.recordConfirmation(trx, {
        itemId: item.itemId,
        userId: f.s.acme.ownerId,
      }),
    );
    expect((await stale()).map((s) => s.itemId)).not.toContain(item.itemId);
  });

  it('refuses an unknown or archived item', async () => {
    await expect(
      f.inOrg('acme', (trx) =>
        KnowledgeGraphWriter.recordConfirmation(trx, {
          itemId: randomUUID(),
          userId: f.s.acme.ownerId,
        }),
      ),
    ).rejects.toMatchObject({ code: 'not-found' });
    const gone = await f.item('acme', { status: 'archived' });
    await expect(
      f.inOrg('acme', (trx) =>
        KnowledgeGraphWriter.recordConfirmation(trx, {
          itemId: gone.itemId,
          userId: f.s.acme.ownerId,
        }),
      ),
    ).rejects.toMatchObject({ code: 'validation-failed' });
  });

  it("cannot confirm another organisation's item", async () => {
    const item = await f.item('acme');
    await expect(
      f.inOrg('globex', (trx) =>
        KnowledgeGraphWriter.recordConfirmation(trx, {
          itemId: item.itemId,
          userId: f.s.globex.ownerId,
        }),
      ),
    ).rejects.toMatchObject({ code: 'not-found' });
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  currentVersionIds,
  listVersions,
  nextVersionNumber,
  versionsAt,
} from '../../src/knowledge-graph/repo/versions.ts';
import { kgFixture, type KgFixture, type KgItem } from '../kg-fixture.ts';

const T = (h: number) => new Date(Date.UTC(2026, 10, 1, h));

/** BR2.1 next number, BR8.4 point in time. */
describe('versions repository', () => {
  let f: KgFixture;
  let v1: KgItem;
  let v2: KgItem;
  beforeAll(async () => {
    f = await kgFixture();
    v1 = await f.item('acme', { title: 'First', approvedAt: T(1) });
    v2 = await f.version('acme', v1, { title: 'Second', approvedAt: T(5) });
  });
  afterAll(() => f.close());

  it('gives the next version number', async () => {
    expect(await f.inOrg('acme', (trx) => nextVersionNumber(trx, v1.itemId))).toBe(3);
  });

  it('reads the version current at a past time', async () => {
    const at3 = await f.inOrg('acme', (trx) => versionsAt(trx, [v1.itemId], T(3)));
    expect(at3.get(v1.itemId)).toMatchObject({ versionId: v1.versionId, title: 'First' });
    const at6 = await f.inOrg('acme', (trx) => versionsAt(trx, [v1.itemId], T(6)));
    expect(at6.get(v1.itemId)).toMatchObject({ versionId: v2.versionId, versionNumber: 2 });
  });

  it('has no version before the item was approved', async () => {
    const at0 = await f.inOrg('acme', (trx) => versionsAt(trx, [v1.itemId], T(0)));
    expect(at0.size).toBe(0);
  });

  it('lists versions newest first with proposer and reason', async () => {
    const versions = await f.inOrg('acme', (trx) => listVersions(trx, v1.itemId));
    expect(versions.map((v) => v.versionNumber)).toEqual([2, 1]);
    expect(versions[0]).toMatchObject({
      proposedBy: f.s.acme.ownerId,
      reason: 'fixture reason',
      reviewPeriodDays: 90,
      status: 'active',
    });
  });

  it("reads current version ids, and none of another organisation's items", async () => {
    expect(await f.inOrg('acme', (trx) => currentVersionIds(trx, [v1.itemId]))).toEqual(
      new Map([[v1.itemId, v2.versionId]]),
    );
    expect((await f.inOrg('globex', (trx) => currentVersionIds(trx, [v1.itemId]))).size).toBe(0);
  });
});

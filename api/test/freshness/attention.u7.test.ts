import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/access/principal.ts';
import { createAttention } from '../../src/freshness/index.ts';
import { u7Fixture, type U7Fixture } from '../notifications/setup.ts';

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);

/** W4 (BR4.1, BR4.2, NFR4.4): a person's stale-and-due list. */
describe('stale-and-due list', () => {
  let f: U7Fixture;
  let attention: ReturnType<typeof createAttention>;

  beforeAll(async () => {
    f = await u7Fixture();
    attention = createAttention({ db: f.db });
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.reset();
    // Only the items a test arranges need attention.
    await f.su(`UPDATE items SET last_reviewed_at = now()`);
  });

  const person = async (role: string): Promise<Principal> => {
    const p = await f.addPerson('acme', role);
    return { kind: 'user', id: p.id, role, organisationId: f.orgId('acme') };
  };
  /** An item reviewed `ago` days ago with a 30-day period: due in `30 - ago` days. */
  const reviewed = (
    ago: number,
    owners: { kind: 'user' | 'group' | 'agent'; ref_id: string }[],
    title = `Item reviewed ${ago} days ago`,
  ) => f.item('acme', { approvedAt: daysAgo(ago), reviewPeriodDays: 30, owners, title });
  const me = (p: Principal) => [{ kind: 'user' as const, ref_id: p.id }];

  it('AC5.3.1: two stale and one due within 7 days, earliest due first; a later one is left out', async () => {
    const owner = await person('Contributor');
    const soon = await reviewed(25, me(owner));
    const older = await reviewed(40, me(owner));
    const old = await reviewed(31, me(owner));
    await reviewed(10, me(owner));
    const list = await attention.list(owner);
    expect(list.upToDate).toBe(false);
    expect(list.leftOut).toBe(0);
    expect(list.entries.map((e) => [e.itemId, e.state])).toEqual([
      [older.itemId, 'stale'],
      [old.itemId, 'stale'],
      [soon.itemId, 'due-soon'],
    ]);
    expect(list.entries[2]).toMatchObject({ title: 'Item reviewed 25 days ago' });
    expect(list.entries[2]!.dueAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('AC5.3.2: with nothing stale or due, the person is up to date', async () => {
    const owner = await person('Contributor');
    await reviewed(1, me(owner));
    expect(await attention.list(owner)).toEqual({ entries: [], upToDate: true, leftOut: 0 });
  });

  it("AC5.3.3: another owner's items are not shown", async () => {
    const mine = await person('Contributor');
    const theirs = await person('Contributor');
    await reviewed(40, me(theirs));
    expect((await attention.list(mine)).entries).toEqual([]);
  });

  it('an item owned directly and through a group appears once', async () => {
    const owner = await person('Contributor');
    const group = await f.group('acme', [owner.id]);
    const item = await reviewed(40, [...me(owner), { kind: 'group', ref_id: group }]);
    const viaGroup = await reviewed(35, [{ kind: 'group', ref_id: group }]);
    expect((await attention.list(owner)).entries.map((e) => e.itemId)).toEqual([
      item.itemId,
      viaGroup.itemId,
    ]);
  });

  it('an Approver also sees unowned items, and a Contributor does not', async () => {
    const gone = await person('Contributor');
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [gone.id]);
    const unowned = await reviewed(40, me(gone));
    const someoneElse = await person('Contributor');
    await reviewed(40, me(someoneElse));
    expect((await attention.list(await person('Approver'))).entries.map((e) => e.itemId)).toEqual([
      unowned.itemId,
    ]);
    expect((await attention.list(await person('Admin'))).entries.map((e) => e.itemId)).toEqual([
      unowned.itemId,
    ]);
    expect((await attention.list(await person('Contributor'))).entries).toEqual([]);
  });

  it('archived items are left out', async () => {
    const owner = await person('Contributor');
    const item = await reviewed(40, me(owner));
    await f.version('acme', item, {
      status: 'archived',
      approvedAt: daysAgo(40),
      owners: me(owner),
    });
    expect((await attention.list(owner)).entries).toEqual([]);
  });

  it('201 items needing attention give 200 entries and leftOut 1', async () => {
    const owner = await person('Contributor');
    for (let i = 0; i < 201; i += 1) await reviewed(25, me(owner));
    const list = await attention.list(owner);
    expect(list.entries).toHaveLength(200);
    expect(list.leftOut).toBe(1);
    expect(list.upToDate).toBe(false);
  }, 60_000);

  it('a service account is refused', async () => {
    const owner = await person('Contributor');
    await expect(attention.list({ ...owner, kind: 'service-account' })).rejects.toMatchObject({
      code: 'forbidden',
    });
  });
});

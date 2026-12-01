import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  currentOwners,
  expandToPeople,
  hasActiveOwner,
  itemsOwnedBy,
} from '../../src/knowledge-graph/repo/owners.ts';
import { kgFixture, type KgFixture, type KgItem } from '../kg-fixture.ts';

const T = (h: number) => new Date(Date.UTC(2026, 10, 1, h));

/** BR5.0 current owners, BR5.3 unowned, BR6.4 groups expanded and agents excluded. */
describe('owners repository', () => {
  let f: KgFixture;
  let priya: string, maria: string, gone: string, groupId: string;
  let item: KgItem;
  beforeAll(async () => {
    f = await kgFixture();
    priya = (await f.addPerson('acme')).id;
    maria = (await f.addPerson('acme')).id;
    gone = (await f.addPerson('acme')).id;
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [gone]);
    groupId = randomUUID();
    await f.su(
      `INSERT INTO groups (group_id, organisation_id, name, role) VALUES ($1, $2, 'Finance', 'Contributor')`,
      [groupId, f.orgId('acme')],
    );
    for (const user of [maria, gone])
      await f.su(
        `INSERT INTO group_members (organisation_id, group_id, user_id) VALUES ($1, $2, $3)`,
        [f.orgId('acme'), groupId, user],
      );
    item = await f.item('acme', {
      approvedAt: T(2),
      owners: [
        { kind: 'user', ref_id: priya },
        { kind: 'user', ref_id: gone },
        { kind: 'agent', ref_id: f.s.acme.agent.serviceAccountId },
      ],
    });
    await f.removeOwner('acme', item, priya, T(1)); // before this version: does not count
    await f.removeOwner('acme', item, gone, T(3));
  });
  afterAll(() => f.close());

  it('takes the current version owners minus later ownership changes', async () => {
    const owners = await f.inOrg('acme', (trx) => currentOwners(trx, [item.itemId]));
    expect(owners.get(item.itemId)).toEqual([
      { kind: 'user', ref_id: priya },
      { kind: 'agent', ref_id: f.s.acme.agent.serviceAccountId },
    ]);
  });

  it('expands groups to their active members and leaves out agents and deactivated people', async () => {
    const people = await f.inOrg('acme', (trx) =>
      expandToPeople(trx, [
        { kind: 'group', ref_id: groupId },
        { kind: 'user', ref_id: gone },
        { kind: 'agent', ref_id: f.s.acme.agent.serviceAccountId },
        { kind: 'user', ref_id: priya },
      ]),
    );
    expect(people.sort()).toEqual([maria, priya].sort());
  });

  it('counts an item unowned when no active person or group with an active member is left', async () => {
    expect(
      await f.inOrg('acme', (trx) =>
        hasActiveOwner(trx, [
          { kind: 'user', ref_id: gone },
          { kind: 'agent', ref_id: f.s.acme.agent.serviceAccountId },
        ]),
      ),
    ).toBe(false);
    expect(
      await f.inOrg('acme', (trx) => hasActiveOwner(trx, [{ kind: 'group', ref_id: groupId }])),
    ).toBe(true);
  });

  it('finds the items whose current owners list a person', async () => {
    expect(
      await f.inOrg('acme', (trx) => itemsOwnedBy(trx, { kind: 'user', ref_id: priya })),
    ).toEqual([item.itemId]);
    expect(
      await f.inOrg('acme', (trx) => itemsOwnedBy(trx, { kind: 'user', ref_id: gone })),
    ).toEqual([]);
  });

  it("finds no owners of another organisation's item", async () => {
    expect((await f.inOrg('globex', (trx) => currentOwners(trx, [item.itemId]))).size).toBe(0);
  });
});

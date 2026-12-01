import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addGroupMembers,
  deleteGroup,
  insertGroup,
  listGroups,
  removeGroupMembers,
  updateGroup,
} from '../../src/identity/repo.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

describe('groups repository', () => {
  let f: U2Fixture;
  beforeAll(async () => {
    f = await u2Fixture();
  });
  afterAll(() => f.close());

  it("lists the organisation's groups with role and member ids", async () => {
    const groups = await f.inOrg('acme', (trx) => listGroups(trx));
    expect(groups).toEqual([
      {
        groupId: f.s.acme.groupId,
        name: 'Owners',
        // U3: the seeded Owners group is a Contributor group, so it may own items (BR5.1).
        role: 'Contributor',
        memberUserIds: [f.s.acme.ownerId],
      },
    ]);
  });

  it('creates a group with members, renames it and changes its role', async () => {
    const g = await f.inOrg('acme', async (trx) => {
      const created = await insertGroup(trx, { name: 'Finance', role: 'Contributor' });
      await addGroupMembers(trx, created.groupId, [f.s.acme.contributorId]);
      await updateGroup(trx, created.groupId, { name: 'Finance team', role: 'Approver' });
      return created;
    });
    const groups = await f.inOrg('acme', (trx) => listGroups(trx));
    expect(groups.find((x) => x.groupId === g.groupId)).toEqual({
      groupId: g.groupId,
      name: 'Finance team',
      role: 'Approver',
      memberUserIds: [f.s.acme.contributorId],
    });
  });

  it('removes members and deletes a group with its memberships', async () => {
    const g = await f.inOrg('acme', async (trx) => {
      const created = await insertGroup(trx, { name: 'Temp', role: 'Reader' });
      await addGroupMembers(trx, created.groupId, [f.s.acme.ownerId, f.s.acme.contributorId]);
      await removeGroupMembers(trx, created.groupId, [f.s.acme.ownerId]);
      return created;
    });
    expect(
      (await f.inOrg('acme', (trx) => listGroups(trx))).find((x) => x.groupId === g.groupId),
    ).toMatchObject({ memberUserIds: [f.s.acme.contributorId] });
    expect(await f.inOrg('acme', (trx) => deleteGroup(trx, g.groupId))).toBe(true);
    expect((await f.inOrg('acme', (trx) => listGroups(trx))).map((x) => x.groupId)).not.toContain(
      g.groupId,
    );
  });

  it("never sees or changes another organisation's group", async () => {
    expect(await f.inOrg('acme', (trx) => deleteGroup(trx, f.s.globex.groupId))).toBe(false);
    const globex = await f.inOrg('globex', (trx) => listGroups(trx));
    expect(globex.map((g) => g.groupId)).toEqual([f.s.globex.groupId]);
  });

  it("refuses to add another organisation's person as a member", async () => {
    await expect(
      f.inOrg('acme', (trx) => addGroupMembers(trx, f.s.acme.groupId, [f.s.globex.ownerId])),
    ).rejects.toMatchObject({ code: '23503' });
  });
});

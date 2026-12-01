import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertApprovedItem } from '../../../test/fixtures.ts';
import { changeGroup, changeRole, createGroup, removeGroup } from '../../src/identity/index.ts';
import { domainU2, type DomainU2 } from './u2-setup.ts';

/** BR3.2 last Admin, BR3.3, BR2.5 members, BR2.7 group lifecycle. */
describe('roles and groups', () => {
  let f: DomainU2;
  beforeAll(async () => {
    f = await domainU2();
  });
  afterAll(() => f.close());

  it('changes a role and records it with before and after values', async () => {
    const p = await f.addPerson('acme', 'Reader');
    await changeRole(f.deps, f.admin, p.id, 'Approver');
    const { rows } = await f.su(`SELECT role FROM "user" WHERE id = $1`, [p.id]);
    expect(rows).toEqual([{ role: 'Approver' }]);
    const activity = await f.su(
      `SELECT changed_fields FROM admin_activity WHERE subject_ref = $1`,
      [`user:${p.id}`],
    );
    expect(activity.rows).toEqual([
      { changed_fields: { role: { from: 'Reader', to: 'Approver' } } },
    ]);
  });

  it('protects the last own-role Admin, and refuses a non-Admin', async () => {
    await expect(changeRole(f.deps, f.admin, f.s.acme.ownerId, 'Reader')).rejects.toMatchObject({
      code: 'conflict',
    });
    await expect(
      changeRole(f.deps, f.contributor, f.s.acme.contributorId, 'Admin'),
    ).rejects.toMatchObject({
      code: 'forbidden',
    });
  });

  it('creates a group with active members of this organisation only', async () => {
    const g = await createGroup(f.deps, f.admin, {
      name: 'Finance',
      role: 'Contributor',
      memberUserIds: [f.s.acme.contributorId],
    });
    expect(g).toMatchObject({
      name: 'Finance',
      role: 'Contributor',
      memberUserIds: [f.s.acme.contributorId],
    });
    await expect(
      createGroup(f.deps, f.admin, {
        name: 'Bad',
        role: 'Reader',
        memberUserIds: [f.s.globex.ownerId],
      }),
    ).rejects.toMatchObject({ code: 'validation-failed' });
    await expect(
      createGroup(f.deps, f.admin, { name: 'Empty', role: 'Reader', memberUserIds: [] }),
    ).rejects.toMatchObject({
      code: 'validation-failed',
    });
  });

  it('renames, changes role and members, but never empties a group', async () => {
    const g = await createGroup(f.deps, f.admin, {
      name: 'Ops',
      role: 'Reader',
      memberUserIds: [f.s.acme.ownerId],
    });
    const changed = await changeGroup(f.deps, f.admin, g.groupId, {
      name: 'Operations',
      role: 'Approver',
      addMemberUserIds: [f.s.acme.contributorId],
    });
    expect(changed).toMatchObject({ name: 'Operations', role: 'Approver' });
    await expect(
      changeGroup(f.deps, f.admin, g.groupId, {
        removeMemberUserIds: [f.s.acme.ownerId, f.s.acme.contributorId],
      }),
    ).rejects.toMatchObject({ code: 'conflict' });
  });

  it('refuses to delete a group that owns a current item, and deletes one that does not', async () => {
    await insertApprovedItem(f.t, f.s.acme);
    await expect(removeGroup(f.deps, f.admin, f.s.acme.groupId)).rejects.toMatchObject({
      code: 'conflict',
    });
    const g = await createGroup(f.deps, f.admin, {
      name: 'Temp',
      role: 'Reader',
      memberUserIds: [f.s.acme.ownerId],
    });
    await removeGroup(f.deps, f.admin, g.groupId);
    const { rows } = await f.su(`SELECT 1 FROM groups WHERE group_id = $1`, [g.groupId]);
    expect(rows).toEqual([]);
  });

  it("answers not-found for another organisation's group", async () => {
    await expect(removeGroup(f.deps, f.admin, f.s.globex.groupId)).rejects.toMatchObject({
      code: 'not-found',
    });
  });
});

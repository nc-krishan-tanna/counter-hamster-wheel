import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approvers, canOwn, check } from '../../src/identity/index.ts';
import { domainU2, type DomainU2 } from './u2-setup.ts';

/** BR2.1 role table, BR2.3 server check, BR2.4 who may own, BR2.6 approvers. */
describe('permissions', () => {
  let f: DomainU2;
  beforeAll(async () => {
    f = await domainU2();
  });
  afterAll(() => f.close());

  const as = (role: string) => ({ kind: 'user' as const, id: 'x', role, organisationId: 'o' });

  it.each([
    ['Reader', ['read'], ['propose', 'approve', 'admin']],
    ['Contributor', ['read', 'propose'], ['approve', 'admin']],
    ['Approver', ['read', 'propose', 'approve'], ['admin']],
    ['Admin', ['read', 'propose', 'approve', 'admin'], []],
  ] as const)('%s may do exactly its actions', (role, allowed, denied) => {
    for (const a of allowed) expect(check(as(role), a)).toEqual({ allow: true });
    for (const a of denied)
      expect(check(as(role), a)).toMatchObject({ allow: false, reason: expect.any(String) });
  });

  it('canOwn refuses a Reader and a Reader group, and allows a Contributor', async () => {
    const reader = await f.addPerson('acme', 'Reader');
    // U3: the seeded Owners group is a Contributor group now; use a Reader group of its own.
    const { rows } = await f.su(
      `INSERT INTO groups (organisation_id, name, role) VALUES ($1, 'Readers', 'Reader') RETURNING group_id`,
      [f.s.acme.organisationId],
    );
    const r = await f.inOrg('acme', async (trx) => ({
      reader: await canOwn(trx, { kind: 'user', ref_id: reader.id }),
      group: await canOwn(trx, { kind: 'group', ref_id: rows[0]!.group_id as string }),
      contributor: await canOwn(trx, { kind: 'user', ref_id: f.s.acme.contributorId }),
    }));
    expect(r.reader).toMatchObject({ allow: false, reason: expect.stringContaining('raise') });
    expect(r.group).toMatchObject({ allow: false });
    expect(r.contributor).toEqual({ allow: true });
  });

  it('approvers are the active people whose effective role is Approver or Admin', async () => {
    const approver = await f.addPerson('acme', 'Approver');
    const gone = await f.addPerson('acme', 'Approver');
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [gone.id]);
    const ids = await approvers(f.deps, f.s.acme.organisationId);
    expect(ids).toEqual(expect.arrayContaining([f.s.acme.ownerId, approver.id]));
    expect(ids).not.toContain(gone.id);
    expect(ids).not.toContain(f.s.acme.contributorId);
    expect(ids).not.toContain(f.s.globex.ownerId);
  });
});

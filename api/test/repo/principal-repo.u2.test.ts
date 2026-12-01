import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { principalRecord } from '../../src/identity/repo.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

/** NFR2.1, security design step 5: one query gives status, own role and group roles. */
describe('principal repository', () => {
  let f: U2Fixture;
  beforeAll(async () => {
    f = await u2Fixture();
    await f.su(`UPDATE groups SET role = 'Approver' WHERE group_id = $1`, [f.s.acme.groupId]);
  });
  afterAll(() => f.close());

  it("returns a person's status, own role and the roles of their groups", async () => {
    const record = await f.inOrg('acme', (trx) => principalRecord(trx, f.s.acme.ownerId));
    expect(record).toEqual({ status: 'active', role: 'Admin', groupRoles: ['Approver'] });
  });

  it('returns no group roles for a person in no group', async () => {
    const record = await f.inOrg('acme', (trx) => principalRecord(trx, f.s.acme.contributorId));
    expect(record).toEqual({ status: 'active', role: 'Contributor', groupRoles: [] });
  });

  it('reports a deactivated person as deactivated', async () => {
    const p = await f.addPerson('acme', 'Approver');
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [p.id]);
    expect(await f.inOrg('acme', (trx) => principalRecord(trx, p.id))).toMatchObject({
      status: 'deactivated',
    });
  });

  it("returns nothing for another organisation's person (not an account of this organisation)", async () => {
    expect(
      await f.inOrg('acme', (trx) => principalRecord(trx, f.s.globex.ownerId)),
    ).toBeUndefined();
  });

  it('returns nothing for an unknown id', async () => {
    expect(await f.inOrg('acme', (trx) => principalRecord(trx, 'nobody'))).toBeUndefined();
  });
});

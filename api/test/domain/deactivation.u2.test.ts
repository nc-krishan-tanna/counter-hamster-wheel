import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setPersonStatus } from '../../src/identity/index.ts';
import { domainU2, type DomainU2 } from './u2-setup.ts';

/** BR3.4, BR3.5: sessions end and `user.deactivated` is enqueued in the same transaction. */
describe('deactivation', () => {
  let f: DomainU2;
  beforeAll(async () => {
    f = await domainU2();
  });
  afterAll(() => f.close());

  async function withSession(role = 'Contributor') {
    const p = await f.addPerson('acme', role);
    await f.su(
      `INSERT INTO session (id, "expiresAt", token, "updatedAt", "userId") VALUES (gen_random_uuid()::text, now() + interval '1 day', gen_random_uuid()::text, now(), $1)`,
      [p.id],
    );
    return p;
  }

  it('ends sessions, records it and enqueues user.deactivated with ids only', async () => {
    const p = await withSession();
    await setPersonStatus(f.deps, f.admin, p.id, 'deactivated');
    expect(
      (
        await f.su(`SELECT status, deactivated_at IS NOT NULL AS at FROM "user" WHERE id = $1`, [
          p.id,
        ])
      ).rows,
    ).toEqual([{ status: 'deactivated', at: true }]);
    expect((await f.su(`SELECT 1 FROM session WHERE "userId" = $1`, [p.id])).rows).toEqual([]);
    const jobs = await f.jobs('user.deactivated');
    expect(jobs.at(-1)).toMatchObject({
      organisationId: f.s.acme.organisationId,
      payload: { userId: p.id, deactivatedAt: expect.any(String) },
    });
    expect(
      (await f.su(`SELECT action FROM admin_activity WHERE subject_ref = $1`, [`user:${p.id}`]))
        .rows,
    ).toEqual([{ action: 'deactivate' }]);
  });

  it('saves nothing when the job cannot be enqueued', async () => {
    const p = await withSession();
    const broken = {
      ...f.deps,
      queue: { ...f.deps.queue, enqueue: async () => Promise.reject(new Error('queue down')) },
    };
    await expect(setPersonStatus(broken, f.admin, p.id, 'deactivated')).rejects.toThrow(
      'queue down',
    );
    expect((await f.su(`SELECT status FROM "user" WHERE id = $1`, [p.id])).rows).toEqual([
      { status: 'active' },
    ]);
    expect((await f.su(`SELECT 1 FROM session WHERE "userId" = $1`, [p.id])).rows).toHaveLength(1);
  });

  it('refuses to deactivate the last Admin', async () => {
    await expect(
      setPersonStatus(f.deps, f.admin, f.s.acme.ownerId, 'deactivated'),
    ).rejects.toMatchObject({ code: 'conflict' });
  });

  it('reactivates with role kept', async () => {
    const p = await withSession('Approver');
    await setPersonStatus(f.deps, f.admin, p.id, 'deactivated');
    await setPersonStatus(f.deps, f.admin, p.id, 'active');
    expect(
      (await f.su(`SELECT status, role, deactivated_at FROM "user" WHERE id = $1`, [p.id])).rows,
    ).toEqual([{ status: 'active', role: 'Approver', deactivated_at: null }]);
  });
});

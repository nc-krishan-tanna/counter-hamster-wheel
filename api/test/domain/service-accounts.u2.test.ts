import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServiceAccount, revokeServiceAccount } from '../../src/identity/index.ts';
import { domainU2, type DomainU2 } from './u2-setup.ts';

/** BR4.1, BR4.2, NFR5.11. */
describe('service accounts', () => {
  let f: DomainU2;
  beforeAll(async () => {
    f = await domainU2();
  });
  afterAll(() => f.close());

  it('creates an account whose token is shown once and verifies with the library', async () => {
    const created = await createServiceAccount(f.deps, f.admin, {
      name: 'Docs bot',
      role: 'Reader',
    });
    expect(created.token).toMatch(/^ce_/);
    const verified = await f.deps.auth.api.verifyApiKey({ body: { key: created.token } });
    expect(verified.valid).toBe(true);
    const { rows } = await f.su(`SELECT 1 FROM apikey WHERE key = $1`, [created.token]);
    expect(rows).toEqual([]);
    expect(
      (
        await f.su(`SELECT action FROM admin_activity WHERE subject_ref = $1`, [
          `service-account:${created.serviceAccountId}`,
        ])
      ).rows,
    ).toEqual([{ action: 'service-account-create' }]);
  });

  it('refuses a role above Contributor, and a non-Admin', async () => {
    await expect(
      createServiceAccount(f.deps, f.admin, { name: 'x', role: 'Approver' }),
    ).rejects.toMatchObject({ code: 'validation-failed' });
    await expect(
      createServiceAccount(f.deps, f.contributor, { name: 'x', role: 'Reader' }),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('revokes: the token stops working', async () => {
    const created = await createServiceAccount(f.deps, f.admin, {
      name: 'Temp',
      role: 'Contributor',
    });
    await revokeServiceAccount(f.deps, f.admin, created.serviceAccountId);
    expect((await f.deps.auth.api.verifyApiKey({ body: { key: created.token } })).valid).toBe(
      false,
    );
  });

  it("answers not-found for another organisation's account", async () => {
    await expect(
      revokeServiceAccount(f.deps, f.admin, f.s.globex.agent.serviceAccountId),
    ).rejects.toMatchObject({ code: 'not-found' });
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { effectiveRole, loadPrincipal } from '../../src/identity/index.ts';
import { domainU2, type DomainU2 } from './u2-setup.ts';

/** BR2.2, BR3.3: the effective role is the highest of own and group roles, read every time. */
describe('effective role', () => {
  let f: DomainU2;
  beforeAll(async () => {
    f = await domainU2();
  });
  afterAll(() => f.close());

  it('is the highest of the own role and every group role', () => {
    expect(effectiveRole('Reader', [])).toBe('Reader');
    expect(effectiveRole('Reader', ['Contributor', 'Approver'])).toBe('Approver');
    expect(effectiveRole('Admin', ['Reader'])).toBe('Admin');
  });

  it("raises a person's role through a group, from the next load (BR3.3)", async () => {
    const p = await f.addPerson('acme', 'Reader');
    const load = () =>
      loadPrincipal(f.db, { kind: 'user', id: p.id, organisationId: f.s.acme.organisationId });
    expect((await load()).role).toBe('Reader');
    await f.su(
      `INSERT INTO groups (organisation_id, name, role) VALUES ($1, 'Approvers', 'Approver')`,
      [f.s.acme.organisationId],
    );
    await f.su(
      `INSERT INTO group_members (organisation_id, group_id, user_id) SELECT $1, group_id, $2 FROM groups WHERE name = 'Approvers' AND organisation_id = $1`,
      [f.s.acme.organisationId, p.id],
    );
    expect((await load()).role).toBe('Approver');
  });

  it('refuses a deactivated person as unauthenticated', async () => {
    const p = await f.addPerson('acme', 'Admin');
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [p.id]);
    await expect(
      loadPrincipal(f.db, { kind: 'user', id: p.id, organisationId: f.s.acme.organisationId }),
    ).rejects.toMatchObject({ code: 'unauthenticated' });
  });

  it('refuses a person of another organisation as unauthenticated', async () => {
    await expect(
      loadPrincipal(f.db, {
        kind: 'user',
        id: f.s.globex.ownerId,
        organisationId: f.s.acme.organisationId,
      }),
    ).rejects.toMatchObject({ code: 'unauthenticated' });
  });

  it('gives a service account its own role', async () => {
    const p = await loadPrincipal(f.db, {
      kind: 'service-account',
      id: f.s.acme.agent.serviceAccountId,
      organisationId: f.s.acme.organisationId,
    });
    expect(p).toMatchObject({ kind: 'service-account', role: 'Contributor' });
  });
});

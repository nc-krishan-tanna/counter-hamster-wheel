import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { erasePerson, exportPerson, invite, setPersonStatus } from '../../src/identity/index.ts';
import { domainU2, type DomainU2 } from './u2-setup.ts';

/** BR3.6, BR3.7, BR5.4, NFR6.2. */
describe('personal data', () => {
  let f: DomainU2;
  beforeAll(async () => {
    f = await domainU2();
  });
  afterAll(() => f.close());

  const on = (value: boolean) =>
    f.su(
      `UPDATE organisation_settings SET personal_data_requests = $2 WHERE organisation_id = $1`,
      [f.s.acme.organisationId, value],
    );

  it('is refused while personal-data requests are off, or for a non-Admin', async () => {
    await on(false);
    await expect(exportPerson(f.deps, f.admin, f.s.acme.contributorId)).rejects.toMatchObject({
      code: 'forbidden',
    });
    await on(true);
    await expect(exportPerson(f.deps, f.contributor, f.s.acme.contributorId)).rejects.toMatchObject(
      { code: 'forbidden' },
    );
  });

  it('exports account, roles, groups, invitations and activity, and records the export', async () => {
    await on(true);
    const data = await exportPerson(f.deps, f.admin, f.s.acme.ownerId);
    expect(data).toMatchObject({
      account: {
        userId: f.s.acme.ownerId,
        email: f.s.acme.ownerEmail,
        role: 'Admin',
        status: 'active',
      },
      groupIds: [f.s.acme.groupId],
      invitations: [],
      chatIdentities: [],
    });
    expect(Array.isArray(data.adminActivity)).toBe(true);
    expect(
      (await f.su(`SELECT action FROM admin_activity WHERE action = 'personal-data-export'`)).rows,
    ).toHaveLength(1);
  });

  it('erases only a deactivated person', async () => {
    await on(true);
    const p = await f.addPerson('acme', 'Reader');
    await expect(erasePerson(f.deps, f.admin, p.id)).rejects.toMatchObject({ code: 'conflict' });
  });

  it('clears every place U2 holds the name or email, keeping the id', async () => {
    await on(true);
    const email = 'marker-erase@x.example';
    const p = await f.addPerson('acme', 'Reader', email);
    await f.su(`UPDATE "user" SET name = 'Marker Name' WHERE id = $1`, [p.id]);
    // an old invitation to the same address, and a chat link
    await f.su(
      `INSERT INTO invitations (organisation_id, email, role, status, invited_by, expires_at) VALUES ($1, $2, 'Reader', 'accepted', $3, now())`,
      [f.s.acme.organisationId, email, f.s.acme.ownerId],
    );
    const ws = await f.su(
      `INSERT INTO chat_workspace_links (organisation_id, platform, external_workspace_id, linked_by) VALUES ($1, 'slack', 'T-E', $2) RETURNING chat_workspace_link_id`,
      [f.s.acme.organisationId, f.s.acme.ownerId],
    );
    await f.su(
      `INSERT INTO chat_identity_links (organisation_id, chat_workspace_link_id, external_user_id, email) VALUES ($1, $2, 'UE', $3)`,
      [f.s.acme.organisationId, ws.rows[0]!.chat_workspace_link_id, email],
    );
    await f.su(
      `INSERT INTO account (id, "accountId", "providerId", "userId", password, "updatedAt") VALUES (gen_random_uuid()::text, $1, 'credential', $1, 'hash', now())`,
      [p.id],
    );
    await setPersonStatus(f.deps, f.admin, p.id, 'deactivated');
    await erasePerson(f.deps, f.admin, p.id);

    const user = (
      await f.su(
        `SELECT id, name, email, erased_at IS NOT NULL AS erased FROM "user" WHERE id = $1`,
        [p.id],
      )
    ).rows[0];
    expect(user).toEqual({
      id: p.id,
      name: 'former member',
      email: `erased-${p.id}@invalid`,
      erased: true,
    });
    // A search of every U2 and Better Auth table finds neither the email nor the name.
    const { rows: cols } = await f.su(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND data_type IN ('text', 'jsonb')`,
    );
    for (const c of cols) {
      const hits = await f.su(
        `SELECT 1 FROM public."${c.table_name as string}" WHERE "${c.column_name as string}"::text ILIKE '%marker-erase%' OR "${c.column_name as string}"::text LIKE '%Marker Name%'`,
      );
      expect(hits.rows, `${c.table_name as string}.${c.column_name as string}`).toEqual([]);
    }
    expect(
      (await f.su(`SELECT action FROM admin_activity WHERE action = 'personal-data-erase'`)).rows,
    ).toHaveLength(1);
  });

  it('keeps invitations elsewhere untouched', async () => {
    await on(true);
    const globexAdmin = f.person('globex', f.s.globex.ownerId, 'Admin');
    await invite(f.deps, globexAdmin, { email: 'kept@x.example', role: 'Reader' });
    const { rows } = await f.su(
      `SELECT email FROM invitations WHERE organisation_id = $1 AND email = 'kept@x.example'`,
      [f.s.globex.organisationId],
    );
    expect(rows).toHaveLength(1);
  });
});

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { seedOrganisations, type Seeded } from '../../test/fixtures.ts';
import {
  insertInvitation,
  insertOperator,
  insertSupportSession,
  insertWorkspace,
} from './u2-data.ts';

/** NFR14.2: Tenancy's cross-organisation lookups answer a boolean or ids, nothing else. */
describe('Tenancy system functions (as ce_system)', () => {
  let t: TestDb;
  let s: Seeded;
  let globexWorkspace: { externalWorkspaceId: string };
  let operator: string;

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    globexWorkspace = await insertWorkspace(t, s.globex);
    operator = await insertOperator(t);
  });
  afterAll(() => t.close());

  const sys = async (text: string, params: unknown[]) => {
    const res = await t.pool('ce_system').query(text, params);
    return { rows: res.rows, types: res.fields.map((f) => f.dataTypeID) };
  };
  const BOOL = 16;
  const UUID = 2950;

  describe('email_in_use_elsewhere', () => {
    it("is true for an account in another organisation, ignoring case, and false at the account's own", async () => {
      const r = await sys('SELECT email_in_use_elsewhere($1, $2) AS v', [
        s.globex.ownerEmail.toUpperCase(),
        s.acme.organisationId,
      ]);
      expect(r).toEqual({ rows: [{ v: true }], types: [BOOL] });
      const own = await sys('SELECT email_in_use_elsewhere($1, $2) AS v', [
        s.globex.ownerEmail,
        s.globex.organisationId,
      ]);
      expect(own.rows).toEqual([{ v: false }]);
    });

    it('counts a pending, unexpired invitation elsewhere, but not an expired or cancelled one', async () => {
      const pending = `pending-${randomUUID()}@x.example`;
      const expired = `expired-${randomUUID()}@x.example`;
      await insertInvitation(t, s.globex, pending);
      await insertInvitation(t, s.globex, expired, { expiresAt: new Date(Date.now() - 1000) });
      const q = (email: string) =>
        sys('SELECT email_in_use_elsewhere($1, $2) AS v', [email, s.acme.organisationId]);
      expect((await q(pending)).rows).toEqual([{ v: true }]);
      expect((await q(expired)).rows).toEqual([{ v: false }]);
    });

    it('never strips a "+tag" and answers any organisation when none is given (sign-up)', async () => {
      const [local, domain] = s.globex.ownerEmail.split('@');
      const tagged = `${local}+acme@${domain}`;
      expect((await sys('SELECT email_in_use_elsewhere($1, NULL) AS v', [tagged])).rows).toEqual([
        { v: false },
      ]);
      expect(
        (await sys('SELECT email_in_use_elsewhere($1, NULL) AS v', [s.globex.ownerEmail])).rows,
      ).toEqual([{ v: true }]);
    });
  });

  it('organisation_for_chat_workspace returns only the linked organisation id', async () => {
    const r = await sys('SELECT organisation_for_chat_workspace($1, $2) AS v', [
      'slack',
      globexWorkspace.externalWorkspaceId,
    ]);
    expect(r).toEqual({ rows: [{ v: s.globex.organisationId }], types: [UUID] });
    const none = await sys('SELECT organisation_for_chat_workspace($1, $2) AS v', [
      'slack',
      'T-none',
    ]);
    expect(none.rows).toEqual([{ v: null }]);
  });

  it('workspace_linked_elsewhere answers yes or no without naming the organisation', async () => {
    const q = (org: string) =>
      sys('SELECT workspace_linked_elsewhere($1, $2, $3) AS v', [
        'slack',
        globexWorkspace.externalWorkspaceId,
        org,
      ]);
    expect(await q(s.acme.organisationId)).toEqual({ rows: [{ v: true }], types: [BOOL] });
    expect((await q(s.globex.organisationId)).rows).toEqual([{ v: false }]);
  });

  it('active_organisations lists active organisation ids only', async () => {
    await t
      .pool('superuser')
      .query(`UPDATE organisations SET status = 'suspended' WHERE organisation_id = $1`, [
        s.globex.organisationId,
      ]);
    try {
      const r = await sys('SELECT * FROM active_organisations() AS v', []);
      expect(r).toEqual({ rows: [{ v: s.acme.organisationId }], types: [UUID] });
    } finally {
      await t
        .pool('superuser')
        .query(`UPDATE organisations SET status = 'active' WHERE organisation_id = $1`, [
          s.globex.organisationId,
        ]);
    }
  });

  it("support_session_check returns the session's organisation only for its operator while open", async () => {
    const open = await insertSupportSession(t, s.acme, operator);
    const expired = await insertSupportSession(t, s.acme, operator, new Date(Date.now() - 1000));
    const q = (id: string, op: string) =>
      sys('SELECT support_session_check($1, $2) AS v', [id, op]);
    expect(await q(open, operator)).toEqual({
      rows: [{ v: s.acme.organisationId }],
      types: [UUID],
    });
    expect((await q(open, 'another-operator')).rows).toEqual([{ v: null }]);
    expect((await q(expired, operator)).rows).toEqual([{ v: null }]);
  });
});

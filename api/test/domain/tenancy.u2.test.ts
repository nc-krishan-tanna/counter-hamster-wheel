import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  claimFirstRun,
  firstRunOpen,
  openSupportSession,
  setSuspension,
  signUp,
  supportRead,
  validateAddress,
} from '../../src/tenancy/index.ts';
import { domainU2, type DomainU2 } from './u2-setup.ts';

/** BR6.1 to BR6.10, BR7.1 to BR7.8. */
describe('tenancy', () => {
  let f: DomainU2;
  let operator: string;
  beforeAll(async () => {
    f = await domainU2();
    operator = await f.addOperator();
  });
  afterAll(() => f.close());

  it('checks addresses: pattern, reserved list (BR6.1)', () => {
    expect(validateAddress('northwind')).toBeNull();
    expect(validateAddress('operator')).toBe('address-reserved');
    expect(validateAddress('www')).toBe('address-reserved');
    expect(validateAddress('-bad')).toBe('validation-failed');
    expect(validateAddress('ab')).toBe('validation-failed');
  });

  it('signs up: organisation, settings, first Admin and extraction account, all or none (BR6.2)', async () => {
    const r = await signUp(f.deps, {
      organisationName: 'Northwind',
      address: 'northwind',
      adminName: 'Nia',
      adminEmail: 'nia@northwind.example',
    });
    const { rows } = await f.su(
      `SELECT o.hosting_region, (SELECT count(*)::int FROM organisation_settings s WHERE s.organisation_id = o.organisation_id) AS settings,
              (SELECT role FROM "user" u WHERE u.organisation_id = o.organisation_id) AS role,
              (SELECT count(*)::int FROM service_accounts a WHERE a.organisation_id = o.organisation_id AND purpose = 'extraction') AS extraction
         FROM organisations o WHERE o.organisation_id = $1`,
      [r.organisationId],
    );
    expect(rows).toEqual([
      { hosting_region: 'eu-west-2', settings: 1, role: 'Admin', extraction: 1 },
    ]);
    await expect(
      signUp(f.deps, {
        organisationName: 'X',
        address: 'northwind',
        adminName: 'X',
        adminEmail: 'x@y.example',
      }),
    ).rejects.toMatchObject({ code: 'address-taken' });
    await expect(
      signUp(f.deps, {
        organisationName: 'Y',
        address: 'yonder',
        adminName: 'Y',
        adminEmail: f.s.acme.ownerEmail,
      }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect((await f.su(`SELECT 1 FROM organisations WHERE address = 'yonder'`)).rows).toEqual([]);
  });

  it('first-run claim gives exactly one Admin under concurrency (BR6.9)', async () => {
    const created = await f.su(
      `INSERT INTO organisations (name, address) VALUES ('Solo', 'solo') RETURNING organisation_id`,
    );
    const org = created.rows[0]!.organisation_id as string;
    await f.su(`INSERT INTO organisation_settings (organisation_id) VALUES ($1)`, [org]);
    expect(await firstRunOpen(f.deps, org)).toBe(true);
    const results = await Promise.allSettled([
      claimFirstRun(f.deps, org, {
        name: 'A',
        email: 'a@solo.example',
        password: 'correct horse battery 1',
      }),
      claimFirstRun(f.deps, org, {
        name: 'B',
        email: 'b@solo.example',
        password: 'correct horse battery 2',
      }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'not-found' },
    });
    expect(
      (await f.su(`SELECT count(*)::int AS n FROM "user" WHERE organisation_id = $1`, [org])).rows,
    ).toEqual([{ n: 1 }]);
    expect(await firstRunOpen(f.deps, org)).toBe(false);
  });

  it('suspends and reactivates with a reason, idempotently and recorded once each (BR7.2)', async () => {
    const org = f.s.globex.organisationId;
    await expect(setSuspension(f.deps, operator, org, 'suspended', '')).rejects.toMatchObject({
      code: 'reason-required',
    });
    expect(await setSuspension(f.deps, operator, org, 'suspended', 'unpaid')).toBe(true);
    expect(await setSuspension(f.deps, operator, org, 'suspended', 'unpaid')).toBe(false);
    expect(await setSuspension(f.deps, operator, org, 'active', 'paid')).toBe(true);
    const { rows } = await f.su(
      `SELECT to_status FROM organisation_status_changes WHERE organisation_id = $1 ORDER BY changed_at`,
      [org],
    );
    expect(rows).toEqual([{ to_status: 'suspended' }, { to_status: 'active' }]);
  });

  it('opens a 1-hour support session with a reason, notifying every active Admin (BR7.4, BR7.7)', async () => {
    await expect(
      openSupportSession(f.deps, operator, f.s.acme.organisationId, ''),
    ).rejects.toMatchObject({ code: 'reason-required' });
    const s = await openSupportSession(f.deps, operator, f.s.acme.organisationId, 'ticket 7');
    expect(s.expiresAt.getTime() - s.openedAt.getTime()).toBe(3_600_000);
    expect(f.notices).toEqual([
      {
        recipientId: f.s.acme.ownerId,
        kind: 'support-session-opened',
        subjectRef: `support-session:${s.supportSessionId}`,
      },
    ]);
  });

  it('a support read logs first, then reads in the session organisation only (BR7.5, NFR14.4)', async () => {
    const s = await openSupportSession(f.deps, operator, f.s.acme.organisationId, 'ticket 8');
    const seen = await supportRead(
      f.deps,
      operator,
      s.supportSessionId,
      'search:x',
      async (principal) => principal.organisationId,
    );
    expect(seen).toBe(f.s.acme.organisationId);
    expect(
      (
        await f.su(`SELECT subject_ref FROM support_access_entries WHERE support_session_id = $1`, [
          s.supportSessionId,
        ])
      ).rows,
    ).toEqual([{ subject_ref: 'search:x' }]);
    await expect(
      supportRead(f.deps, 'other-operator', s.supportSessionId, 'search:y', async () => 1),
    ).rejects.toMatchObject({
      code: 'forbidden',
    });
  });

  it('a support read that cannot be logged returns nothing (NFR9.2)', async () => {
    const s = await openSupportSession(f.deps, operator, f.s.acme.organisationId, 'ticket 9');
    let read = false;
    await expect(
      supportRead(f.deps, operator, s.supportSessionId, 'x'.repeat(400), async () => {
        read = true;
      }),
    ).rejects.toBeTruthy();
    expect(read).toBe(false);
  });
});

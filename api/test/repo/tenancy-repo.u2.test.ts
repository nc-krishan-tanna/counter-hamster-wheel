import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  findOrganisationById,
  insertStatusChange,
  insertSupportAccess,
  insertSupportSession,
  listOrganisationsPage,
  listSupportAccess,
  setOrganisationStatus,
} from '../../src/tenancy/repo.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

describe('tenancy repository', () => {
  let f: U2Fixture;
  let operator: string;
  beforeAll(async () => {
    f = await u2Fixture();
    operator = await f.addOperator();
  });
  afterAll(() => f.close());

  it('reads an organisation by id with status and region', async () => {
    expect(await findOrganisationById(f.db, f.s.acme.organisationId)).toEqual({
      organisationId: f.s.acme.organisationId,
      name: 'Acme',
      address: 'acme',
      status: 'active',
      suspendedReason: null,
      hostingRegion: null,
    });
    expect(
      await findOrganisationById(f.db, '00000000-0000-4000-8000-000000000000'),
    ).toBeUndefined();
  });

  it('sets the status with its record in the same transaction', async () => {
    await f.inOrg('globex', async (trx) => {
      await setOrganisationStatus(trx, f.s.globex.organisationId, 'suspended', 'unpaid');
      await insertStatusChange(trx, {
        operatorId: operator,
        fromStatus: 'active',
        toStatus: 'suspended',
        reason: 'unpaid',
      });
    });
    expect(await findOrganisationById(f.db, f.s.globex.organisationId)).toMatchObject({
      status: 'suspended',
      suspendedReason: 'unpaid',
    });
    const { rows } = await f.su(
      'SELECT organisation_id, to_status FROM organisation_status_changes',
    );
    expect(rows).toEqual([{ organisation_id: f.s.globex.organisationId, to_status: 'suspended' }]);
  });

  it('opens a support session and pages its log entries newest first', async () => {
    const session = await f.inOrg('acme', (trx) =>
      insertSupportSession(trx, {
        operatorId: operator,
        reason: 'ticket 42',
        expiresAt: new Date(Date.now() + 3_600_000),
      }),
    );
    for (const subject of ['search:a', 'item:b', 'history:b']) {
      await f.inOrg('acme', (trx) =>
        insertSupportAccess(trx, {
          supportSessionId: session.supportSessionId,
          operatorId: operator,
          subjectRef: subject,
          reason: 'ticket 42',
        }),
      );
    }
    const page = await f.inOrg('acme', (trx) => listSupportAccess(trx, { limit: 2 }));
    expect(page.entries.map((e) => e.subjectRef)).toEqual(['history:b', 'item:b']);
    const next = await f.inOrg('acme', (trx) =>
      listSupportAccess(trx, { limit: 2, cursor: page.nextCursor ?? undefined }),
    );
    expect(next.entries.map((e) => e.subjectRef)).toEqual(['search:a']);
    expect(
      (await f.inOrg('globex', (trx) => listSupportAccess(trx, { limit: 10 }))).entries,
    ).toEqual([]);
  });

  it('lists organisations with counts only, searchable by name or address', async () => {
    const page = await listOrganisationsPage(f.db, { limit: 10 });
    expect(page.organisations.map((o) => o.address)).toEqual(['acme', 'globex']);
    expect(page.organisations[0]).toEqual({
      organisationId: f.s.acme.organisationId,
      name: 'Acme',
      address: 'acme',
      status: 'active',
      people: 2,
      items: 0,
      // U19 (CC14).
      storageBytes: 0,
    });
    expect(
      (await listOrganisationsPage(f.db, { limit: 10, q: 'glob' })).organisations,
    ).toHaveLength(1);
  });
});

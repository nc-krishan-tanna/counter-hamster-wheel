import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/access/principal.ts';
import { createRiskSettings } from '../../src/impact-assessment/settings.ts';
import { u2Fixture, type OrgName, type U2Fixture } from '../u2-fixture.ts';

/** BR3.5, NFR5.1, NFR9.1 (W5): the Admin-only risk settings service. */
describe('risk settings service', () => {
  let f: U2Fixture;
  const at = new Date('2026-12-02T08:00:00Z');
  const valid = {
    mediumAffectedCount: 4,
    highAffectedCount: 10,
    mediumTypes: ['decision', 'process'],
    highContradictionTypes: ['business-rule-or-policy'],
  };

  beforeAll(async () => {
    f = await u2Fixture();
    // A custom type that was later retired (BR3.5: only active types may be saved).
    for (const [version, status] of [
      [1, 'active'],
      [2, 'retired'],
    ] as const)
      await f.su(
        `INSERT INTO item_types (organisation_id, type_key, version, name, built_in, status, proposal_id, approved_by, approved_at)
         VALUES ($1, 'old-kind', $2, 'Old kind', false, $3, $4, $5, now())`,
        [f.s.acme.organisationId, version, status, randomUUID(), f.s.acme.ownerId],
      );
  });
  afterAll(() => f.close());
  beforeEach(() => f.su('DELETE FROM risk_settings'));

  const service = () => createRiskSettings({ db: f.db, now: () => at });
  const as = (org: OrgName, role: string, id = f.s[org].ownerId): Principal => ({
    kind: 'user',
    id,
    role,
    organisationId: f.s[org].organisationId,
  });
  const admin = () => as('acme', 'Admin');
  const fieldsOf = (p: Promise<unknown>) =>
    p.then(
      () => undefined,
      (e: { code: string; errors: { field: string }[] }) => ({
        code: e.code,
        fields: e.errors.map((x) => x.field),
      }),
    );

  it('reads the defaults before anything is saved', async () => {
    expect(await service().read(admin())).toEqual({
      mediumAffectedCount: 5,
      highAffectedCount: 15,
      mediumTypes: ['business-rule-or-policy', 'decision', 'context'],
      highContradictionTypes: ['business-rule-or-policy', 'decision'],
    });
  });

  it('only an Admin reads or saves (BR3.5)', async () => {
    for (const role of ['Reader', 'Contributor', 'Approver']) {
      await expect(service().read(as('acme', role))).rejects.toMatchObject({ code: 'forbidden' });
      await expect(service().save(as('acme', role), valid)).rejects.toMatchObject({
        code: 'forbidden',
      });
    }
    expect((await f.su('SELECT count(*)::int AS n FROM risk_settings')).rows[0]?.n).toBe(0);
  });

  it('refuses highAffectedCount not above mediumAffectedCount, naming the field', async () => {
    expect(await fieldsOf(service().save(admin(), { ...valid, mediumAffectedCount: 10 }))).toEqual({
      code: 'validation-failed',
      fields: ['highAffectedCount'],
    });
  });

  it('refuses a count below 1 or not a whole number', async () => {
    expect(await fieldsOf(service().save(admin(), { ...valid, mediumAffectedCount: 0 }))).toEqual({
      code: 'validation-failed',
      fields: ['mediumAffectedCount'],
    });
    expect(await fieldsOf(service().save(admin(), { ...valid, highAffectedCount: 2.5 }))).toEqual({
      code: 'validation-failed',
      fields: ['highAffectedCount'],
    });
  });

  it('refuses an unknown or retired type key, naming the field', async () => {
    expect(
      await fieldsOf(service().save(admin(), { ...valid, mediumTypes: ['no-such-type'] })),
    ).toEqual({ code: 'validation-failed', fields: ['mediumTypes'] });
    expect(
      await fieldsOf(service().save(admin(), { ...valid, highContradictionTypes: ['old-kind'] })),
    ).toEqual({ code: 'validation-failed', fields: ['highContradictionTypes'] });
  });

  it('a save records who and when, writes the activity entry with old and new values, and reads back', async () => {
    const saved = await service().save(admin(), valid);
    expect(saved).toEqual({ ...valid, updatedBy: f.s.acme.ownerId, updatedAt: at });
    expect(await service().read(admin())).toEqual(saved);
    const { rows } = await f.su(
      `SELECT actor_id, changed_fields FROM admin_activity WHERE action = 'risk-settings.saved' AND organisation_id = $1 ORDER BY occurred_at DESC LIMIT 1`,
      [f.s.acme.organisationId],
    );
    expect(rows[0]).toMatchObject({
      actor_id: f.s.acme.ownerId,
      changed_fields: { old: { mediumAffectedCount: 5 }, new: { mediumAffectedCount: 4 } },
    });
  });

  it("keeps organisations apart: Globex's Admin never reads or changes Acme's settings", async () => {
    await service().save(admin(), valid);
    expect((await service().read(as('globex', 'Admin'))).mediumAffectedCount).toBe(5);
    expect(
      await fieldsOf(
        service().save(as('globex', 'Admin'), { ...valid, mediumTypes: ['old-kind'] }),
      ),
    ).toEqual({ code: 'validation-failed', fields: ['mediumTypes'] });
    expect((await service().read(admin())).mediumAffectedCount).toBe(4);
  });
});

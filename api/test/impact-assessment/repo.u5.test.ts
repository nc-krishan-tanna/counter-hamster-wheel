import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_RISK_SETTINGS,
  getRiskSettings,
  saveRiskSettings,
} from '../../src/impact-assessment/repo.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

/** U5 RiskSettings data access (entities.md; BR3.5; NFR9.1, NFR14.1). */
describe('risk settings repository', () => {
  let f: U2Fixture;
  const values = {
    mediumAffectedCount: 3,
    highAffectedCount: 9,
    mediumTypes: ['process'],
    highContradictionTypes: ['decision'],
  };

  beforeAll(async () => {
    f = await u2Fixture();
  });
  afterAll(() => f.close());
  // The activity record is insert-only: each test reads only the entries made after it started.
  let seen: string[] = [];
  beforeEach(async () => {
    await f.su('DELETE FROM risk_settings');
    seen = (await f.su('SELECT entry_id FROM admin_activity')).rows.map((r) => String(r.entry_id));
  });

  const activity = async () =>
    (
      await f.su(
        `SELECT organisation_id, actor_id, subject_ref, changed_fields FROM admin_activity
          WHERE action = 'risk-settings.saved' AND NOT (entry_id = ANY($1::uuid[])) ORDER BY occurred_at`,
        [seen],
      )
    ).rows;

  it('reads the defaults for an organisation with no row', async () => {
    const read = await f.inOrg('acme', (trx) => getRiskSettings(trx));
    expect(read).toEqual({ ...DEFAULT_RISK_SETTINGS, updatedBy: null, updatedAt: null });
    expect(DEFAULT_RISK_SETTINGS).toEqual({
      mediumAffectedCount: 5,
      highAffectedCount: 15,
      mediumTypes: ['business-rule-or-policy', 'decision', 'context'],
      highContradictionTypes: ['business-rule-or-policy', 'decision'],
    });
  });

  it('inserts the one row on the first save, then updates it, recording who and when', async () => {
    const at = new Date('2026-12-01T10:00:00Z');
    const saved = await f.inOrg('acme', (trx) =>
      saveRiskSettings(trx, values, { actorId: f.s.acme.ownerId, now: at }),
    );
    expect(saved).toEqual({ ...values, updatedBy: f.s.acme.ownerId, updatedAt: at });
    await f.inOrg('acme', (trx) =>
      saveRiskSettings(
        trx,
        { ...values, highAffectedCount: 12 },
        { actorId: f.s.acme.ownerId, now: new Date('2026-12-01T11:00:00Z') },
      ),
    );
    const rows = (await f.su('SELECT organisation_id, high_affected_count FROM risk_settings'))
      .rows;
    expect(rows).toEqual([{ organisation_id: f.s.acme.organisationId, high_affected_count: 12 }]);
    expect((await f.inOrg('acme', (trx) => getRiskSettings(trx))).highAffectedCount).toBe(12);
  });

  it('writes one activity entry per save with the old and new values (NFR9.1)', async () => {
    await f.inOrg('acme', (trx) => saveRiskSettings(trx, values, { actorId: f.s.acme.ownerId }));
    const entries = await activity();
    expect(entries).toEqual([
      {
        organisation_id: f.s.acme.organisationId,
        actor_id: f.s.acme.ownerId,
        subject_ref: 'risk-settings',
        changed_fields: {
          old: DEFAULT_RISK_SETTINGS,
          new: values,
        },
      },
    ]);
  });

  it('rolls the save back when the activity entry cannot be written', async () => {
    await expect(
      f.inOrg('acme', (trx) =>
        saveRiskSettings(trx, values, {
          actorId: f.s.acme.ownerId,
          recordActivity: async () => {
            throw new Error('activity write failed');
          },
        }),
      ),
    ).rejects.toThrow('activity write failed');
    expect((await f.su('SELECT count(*)::int AS n FROM risk_settings')).rows[0]?.n).toBe(0);
    expect(await activity()).toEqual([]);
  });

  it("keeps organisations apart: B reads defaults while A has a row, and B's save leaves A's", async () => {
    await f.inOrg('acme', (trx) => saveRiskSettings(trx, values, { actorId: f.s.acme.ownerId }));
    expect((await f.inOrg('globex', (trx) => getRiskSettings(trx))).mediumAffectedCount).toBe(5);
    await f.inOrg('globex', (trx) =>
      saveRiskSettings(
        trx,
        { ...values, mediumAffectedCount: 7, highAffectedCount: 8 },
        { actorId: f.s.globex.ownerId },
      ),
    );
    expect((await f.inOrg('acme', (trx) => getRiskSettings(trx))).mediumAffectedCount).toBe(3);
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contrastRatio, readSettings, saveSettings } from '../../src/settings/index.ts';
import { domainU2, type DomainU2 } from './u2-setup.ts';

/** BR5.1 to BR5.7. */
describe('organisation settings', () => {
  let f: DomainU2;
  beforeAll(async () => {
    f = await domainU2();
  });
  afterAll(() => f.close());

  it('starts with the defaults (BR5.2)', async () => {
    expect(await readSettings(f.deps, f.admin)).toMatchObject({
      privacyPreset: 'none',
      sensitiveContentPolicy: 'keep-raw-admin-only',
      rawContentRetentionDays: null,
      personalDataRequests: false,
      defaultReviewPeriodDays: 90,
    });
  });

  it('a GDPR preset fills its settings, and each stays changeable (BR5.1)', async () => {
    const saved = await saveSettings(f.deps, f.admin, { privacyPreset: 'uk-gdpr' });
    expect(saved).toMatchObject({
      privacyPreset: 'uk-gdpr',
      sensitiveContentPolicy: 'keep-raw-admin-only',
      rawContentRetentionDays: 90,
      personalDataRequests: true,
    });
    const changed = await saveSettings(f.deps, f.admin, { rawContentRetentionDays: 30 });
    expect(changed).toMatchObject({ privacyPreset: 'uk-gdpr', rawContentRetentionDays: 30 });
  });

  it('checks brand colour contrast at 4.5:1 against both themes (BR5.5)', async () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 0);
    await expect(saveSettings(f.deps, f.admin, { primaryColour: '#ffff00' })).rejects.toMatchObject(
      {
        code: 'validation-failed',
        errors: [{ field: 'primaryColour', message: expect.stringContaining('light') }],
      },
    );
    await expect(saveSettings(f.deps, f.admin, { primaryColour: '#000000' })).rejects.toMatchObject(
      {
        errors: [{ field: 'primaryColour', message: expect.stringContaining('dark') }],
      },
    );
  });

  it('records every change with its fields and values (BR5.6)', async () => {
    await saveSettings(f.deps, f.admin, { defaultReviewPeriodDays: 120 });
    const { rows } = await f.su(
      `SELECT changed_fields FROM admin_activity WHERE action = 'settings-change' ORDER BY occurred_at DESC LIMIT 1`,
    );
    expect(rows[0]!.changed_fields).toEqual({ defaultReviewPeriodDays: { from: 90, to: 120 } });
  });

  it('only Admins change settings; members read branding and review period only (BR5.7)', async () => {
    await expect(
      saveSettings(f.deps, f.contributor, { defaultReviewPeriodDays: 10 }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    const seen = await readSettings(f.deps, f.contributor);
    expect(Object.keys(seen).sort()).toEqual([
      'defaultReviewPeriodDays',
      'logoRef',
      'primaryColour',
    ]);
  });
});

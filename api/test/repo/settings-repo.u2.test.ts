import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getSettings, updateSettings } from '../../src/settings/repo.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

describe('settings repository', () => {
  let f: U2Fixture;
  beforeAll(async () => {
    f = await u2Fixture();
  });
  afterAll(() => f.close());

  it("reads the organisation's settings with the defaults (BR5.2)", async () => {
    expect(await f.inOrg('acme', (trx) => getSettings(trx))).toEqual({
      privacyPreset: 'none',
      securityClassifications: [],
      sensitiveContentPolicy: 'keep-raw-admin-only',
      rawContentRetentionDays: null,
      personalDataRequests: false,
      defaultReviewPeriodDays: 90,
      logoRef: null,
      primaryColour: null,
      updatedBy: null,
      updatedAt: expect.any(Date),
    });
  });

  it('updates the given fields and who changed them', async () => {
    await f.inOrg('acme', (trx) =>
      updateSettings(
        trx,
        { privacyPreset: 'gdpr', securityClassifications: ['Internal'], primaryColour: '#1a4d8f' },
        f.s.acme.ownerId,
      ),
    );
    expect(await f.inOrg('acme', (trx) => getSettings(trx))).toMatchObject({
      privacyPreset: 'gdpr',
      securityClassifications: ['Internal'],
      primaryColour: '#1a4d8f',
      updatedBy: f.s.acme.ownerId,
    });
  });

  it("never changes another organisation's settings", async () => {
    await f.inOrg('acme', (trx) =>
      updateSettings(trx, { defaultReviewPeriodDays: 30 }, f.s.acme.ownerId),
    );
    expect(await f.inOrg('globex', (trx) => getSettings(trx))).toMatchObject({
      defaultReviewPeriodDays: 90,
    });
  });
});

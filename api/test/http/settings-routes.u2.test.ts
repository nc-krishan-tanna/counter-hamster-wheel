import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { u2Api, type U2Api } from './u2-harness.ts';

/** C1 settings tag (U2): GET and PUT /v1/settings/organisation. */
describe('settings routes', () => {
  let f: U2Api;
  let admin: string;
  let contributor: string;
  beforeAll(async () => {
    f = await u2Api();
    admin = await f.ownerCookie('acme');
    contributor = await f.signIn('acme', f.s.acme.contributorEmail, f.s.acme.contributorPassword);
  });
  afterAll(() => f.close());

  it('Admins read everything; members read branding and the review period', async () => {
    expect(
      (await f.call({ url: '/v1/settings/organisation', cookie: admin })).json(),
    ).toMatchObject({ privacyPreset: 'none', personalDataRequests: false });
    expect(
      Object.keys(
        (await f.call({ url: '/v1/settings/organisation', cookie: contributor })).json(),
      ).sort(),
    ).toEqual(['defaultReviewPeriodDays', 'logoRef', 'primaryColour']);
  });

  it('PUT applies a preset and returns the saved settings', async () => {
    const res = await f.call({
      method: 'PUT',
      url: '/v1/settings/organisation',
      cookie: admin,
      body: { privacyPreset: 'gdpr' },
    });
    expect(res.json()).toMatchObject({
      privacyPreset: 'gdpr',
      personalDataRequests: true,
      rawContentRetentionDays: 90,
    });
  });

  it('PUT refuses a low-contrast colour, a bad review period, and a non-Admin', async () => {
    expect(
      (
        await f.call({
          method: 'PUT',
          url: '/v1/settings/organisation',
          cookie: admin,
          body: { primaryColour: '#eeeeee' },
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await f.call({
          method: 'PUT',
          url: '/v1/settings/organisation',
          cookie: admin,
          body: { defaultReviewPeriodDays: 0 },
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await f.call({
          method: 'PUT',
          url: '/v1/settings/organisation',
          cookie: contributor,
          body: { defaultReviewPeriodDays: 30 },
        })
      ).statusCode,
    ).toBe(403);
  });
});

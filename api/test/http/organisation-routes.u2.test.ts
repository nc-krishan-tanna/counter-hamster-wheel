import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { u2Api, type U2Api } from './u2-harness.ts';

/** C1 organisation tag (U2): current organisation, sign-up, first run, logs. */
describe('organisation routes (hosted)', () => {
  let f: U2Api;
  let admin: string;
  beforeAll(async () => {
    f = await u2Api({ installMode: 'hosted' });
    admin = await f.ownerCookie('acme');
  });
  afterAll(() => f.close());

  it('GET /v1/organisation shows the hosting region', async () => {
    expect((await f.call({ url: '/v1/organisation', cookie: admin })).json()).toEqual({
      organisationId: f.s.acme.organisationId,
      name: 'Acme',
      address: 'acme',
      status: 'active',
      hostingRegion: null,
    });
  });

  it('GET /v1/organisation/public needs no sign-in', async () => {
    // U19 (CC9) adds hosted and setupOpen.
    expect((await f.call({ url: '/v1/organisation/public' })).json()).toEqual({
      name: 'Acme',
      status: 'active',
      hosted: true,
      setupOpen: false,
    });
  });

  it('POST /v1/signup at the bare address only', async () => {
    const body = {
      organisationName: 'Initech',
      address: 'initech',
      adminName: 'Ivy',
      adminEmail: 'ivy@initech.example',
    };
    const res = await f.call({ method: 'POST', url: '/v1/signup', host: 'localhost', body });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      organisationId: expect.any(String),
      url: 'https://initech.localhost',
    });
    expect(
      (await f.call({ method: 'POST', url: '/v1/signup', host: 'localhost', body })).json().code,
    ).toBe('address-taken');
    expect(
      (
        await f.call({
          method: 'POST',
          url: '/v1/signup',
          host: 'localhost',
          body: { ...body, address: 'admin' },
        })
      ).json().code,
    ).toBe('address-reserved');
    expect(
      (await f.call({ method: 'POST', url: '/v1/signup', org: 'acme', body })).statusCode,
    ).toBe(404);
  });

  it('POST /v1/setup is not found on the hosted service', async () => {
    expect(
      (
        await f.call({
          method: 'POST',
          url: '/v1/setup',
          body: { name: 'x', email: 'x@x.example', password: 'long enough password' },
        })
      ).statusCode,
    ).toBe(404);
  });

  it('GET /v1/organisation/admin-activity and support-access for Admins', async () => {
    await f.call({
      method: 'PUT',
      url: '/v1/settings/organisation',
      cookie: admin,
      body: { defaultReviewPeriodDays: 60 },
    });
    const activity = await f.call({ url: '/v1/organisation/admin-activity', cookie: admin });
    expect(activity.json().entries[0]).toMatchObject({ action: 'settings-change' });
    expect(
      (await f.call({ url: '/v1/organisation/support-access', cookie: admin })).json(),
    ).toEqual({ entries: [], nextCursor: null });
  });
});

describe('organisation routes (self-hosted)', () => {
  let f: U2Api;
  beforeAll(async () => {
    f = await u2Api({ installMode: 'self-hosted' });
  });
  afterAll(() => f.close());

  it('has no sign-up and no support log', async () => {
    expect(
      (await f.call({ method: 'POST', url: '/v1/signup', host: 'localhost', body: {} })).statusCode,
    ).toBe(404);
    const admin = await f.ownerCookie('acme');
    expect(
      (await f.call({ url: '/v1/organisation/support-access', cookie: admin })).statusCode,
    ).toBe(404);
  });

  it('POST /v1/setup gives the first visitor Admin, then is gone', async () => {
    const solo = await f.su(
      `INSERT INTO organisations (name, address) VALUES ('Solo', 'solo') RETURNING organisation_id`,
    );
    await f.su(`INSERT INTO organisation_settings (organisation_id) VALUES ($1)`, [
      solo.rows[0]!.organisation_id,
    ]);
    const body = { name: 'Sam', email: 'sam@solo.example', password: 'a long first-run password' };
    expect(
      (await f.call({ method: 'POST', url: '/v1/setup', host: 'solo.localhost', body })).statusCode,
    ).toBe(201);
    expect(
      (
        await f.call({
          method: 'POST',
          url: '/v1/setup',
          host: 'solo.localhost',
          body: { ...body, email: 'eve@solo.example' },
        })
      ).statusCode,
    ).toBe(404);
  });
});

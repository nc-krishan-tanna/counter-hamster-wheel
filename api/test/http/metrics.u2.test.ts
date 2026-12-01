import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { u2Api, type U2Api } from './u2-harness.ts';

/** NFR13.1 to NFR13.4: each U2 counter and histogram moves. */
describe('U2 metrics', () => {
  let f: U2Api;
  beforeAll(async () => {
    f = await u2Api();
  });
  afterAll(() => f.close());

  const value = async (name: string, labels: Record<string, string> = {}) => {
    // A histogram's _count series sits under its base name.
    const base = name.replace(/_count$/, '');
    const m = (await f.metrics.registry.getMetricsAsJSON()).find((x) => x.name === base);
    const v = (m?.values ?? [])
      .filter((x) => base === name || (x as { metricName?: string }).metricName === name)
      .filter((x) => Object.entries(labels).every(([k, l]) => x.labels[k] === l));
    return v.reduce((sum, x) => sum + x.value, 0);
  };

  it('counts sign-ins by outcome and times password sign-in', async () => {
    await f.ownerCookie('acme');
    await f.call({
      method: 'POST',
      url: '/api/auth/sign-in/email',
      headers: { 'content-type': 'application/json', origin: 'https://acme.localhost' },
      body: { email: 'x@x.example', password: 'nope' },
    });
    expect(await value('ce_signin_total', { method: 'password', outcome: 'ok' })).toBe(1);
    expect(await value('ce_signin_total', { method: 'password', outcome: 'refused' })).toBe(1);
    expect(await value('ce_password_signin_seconds_count')).toBe(2);
  });

  it('counts rate-limit and suspended refusals', async () => {
    for (let i = 0; i < 6; i += 1)
      await f.call({
        method: 'POST',
        url: '/api/auth/sign-in/email',
        headers: { 'content-type': 'application/json', origin: 'https://acme.localhost' },
        body: { email: 'lock@x.example', password: 'nope' },
      });
    expect(await value('ce_rate_limited_total', { limit: 'password_account' })).toBe(1);
    expect(await value('ce_signin_total', { outcome: 'locked' })).toBe(1);
    await f.su(`UPDATE organisations SET status = 'suspended' WHERE organisation_id = $1`, [
      f.s.globex.organisationId,
    ]);
    await f.call({ url: '/v1/organisation/public', org: 'globex' });
    await f.su(`UPDATE organisations SET status = 'active' WHERE organisation_id = $1`, [
      f.s.globex.organisationId,
    ]);
    expect(
      await value('ce_suspended_refusals_total', { organisation_id: f.s.globex.organisationId }),
    ).toBe(1);
  });

  it('times the access check and counts operator actions', async () => {
    await f.call({ url: '/v1/me', token: f.s.acme.agent.token });
    expect(await value('ce_access_check_seconds_count')).toBeGreaterThan(0);
    const op = await f.operatorCookie();
    await f.call({
      method: 'PUT',
      url: `/operator/organisations/${f.s.globex.organisationId}/suspension`,
      host: 'operator.localhost',
      cookie: op,
      body: { reason: 'r' },
    });
    await f.call({
      method: 'DELETE',
      url: `/operator/organisations/${f.s.globex.organisationId}/suspension`,
      host: 'operator.localhost',
      cookie: op,
      body: { reason: 'r' },
    });
    const s = await f.call({
      method: 'POST',
      url: `/operator/organisations/${f.s.acme.organisationId}/support-sessions`,
      host: 'operator.localhost',
      cookie: op,
      body: { reason: 'r' },
    });
    await f.call({
      url: `/operator/support-sessions/${s.json().supportSessionId}/items?q=x`,
      host: 'operator.localhost',
      cookie: op,
    });
    expect(await value('ce_organisation_status_changes_total', { to_status: 'suspended' })).toBe(1);
    expect(await value('ce_organisation_status_changes_total', { to_status: 'active' })).toBe(1);
    expect(
      await value('ce_support_sessions_opened_total', { organisation_id: f.s.acme.organisationId }),
    ).toBe(1);
    expect(
      await value('ce_support_reads_total', { organisation_id: f.s.acme.organisationId }),
    ).toBe(1);
  });
});

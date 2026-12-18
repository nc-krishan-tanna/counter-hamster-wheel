import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { enforceRouteClasses, ROUTE_CLASSES, TRUSTED_PROXIES } from '../../src/access/pipeline.ts';
import { u2Api, type U2Api } from './u2-harness.ts';

/** Security design, request pipeline and route classes (W3). */
describe('request pipeline', () => {
  let f: U2Api;
  let owner: string;
  beforeAll(async () => {
    f = await u2Api();
    owner = await f.ownerCookie('acme');
  });
  afterAll(() => f.close());

  it('registers every route under exactly one known class', () => {
    expect(ROUTE_CLASSES).toEqual([
      'health',
      'org-public',
      'first-run',
      'bare',
      'org-signed-in',
      'internal',
      'internal-chatbot',
      'operator',
      'operator-public',
    ]);
    const missing = f.app.routeClasses.filter(
      (r) => !ROUTE_CLASSES.includes(r.routeClass as never),
    );
    expect(missing).toEqual([]);
    expect(f.app.routeClasses.length).toBeGreaterThan(30);
  });

  it('fails start-up for a route with no class', async () => {
    const app = Fastify();
    enforceRouteClasses(app);
    app.get('/unclassed', async () => 'x');
    await expect(app.ready()).rejects.toThrow(/route class/);
  });

  it('answers an unknown organisation not-found before any credential is read', async () => {
    const res = await f.call({ url: '/v1/me', host: 'nobody.localhost', cookie: owner });
    expect(res.json()).toMatchObject({ code: 'not-found' });
  });

  it('answers a suspended organisation before authentication, then nothing else', async () => {
    await f.su(`UPDATE organisations SET status = 'suspended' WHERE organisation_id = $1`, [
      f.s.globex.organisationId,
    ]);
    try {
      for (const r of [
        await f.call({ url: '/v1/me', org: 'globex' }),
        await f.call({ url: '/v1/organisation/public', org: 'globex' }),
        await f.call({ url: '/v1/items', org: 'globex', token: f.s.globex.agent.token }),
      ]) {
        expect(r.statusCode).toBe(403);
        expect(r.json()).toMatchObject({ code: 'organisation-suspended' });
      }
    } finally {
      await f.su(`UPDATE organisations SET status = 'active' WHERE organisation_id = $1`, [
        f.s.globex.organisationId,
      ]);
    }
  });

  it('checks the role before any data is read: a Reader cannot propose', async () => {
    const p = await f.addPerson('acme', 'Reader');
    await f.su(
      `INSERT INTO account (id, "accountId", "providerId", "userId", password, "updatedAt") SELECT gen_random_uuid()::text, $1, 'credential', $1, password, now() FROM account WHERE "userId" = $2`,
      [p.id, f.s.acme.contributorId],
    );
    const cookie = await f.signIn('acme', p.email, f.s.acme.contributorPassword);
    const res = await f.call({
      method: 'POST',
      url: '/v1/proposals',
      cookie,
      headers: { 'idempotency-key': 'k1' },
      body: {
        kind: 'create',
        reason: 'r',
        changes: {
          title: 't',
          type: 'system',
          content: 'c',
          owners: [{ kind: 'user', ref_id: p.id }],
        },
      },
    });
    expect(res.statusCode).toBe(403);
  });

  it('trusts a forwarded-for header only from the private network (the app uses TRUSTED_PROXIES)', async () => {
    const app = Fastify({ trustProxy: TRUSTED_PROXIES });
    app.get('/ip', async (req) => req.ip);
    const ip = (remoteAddress: string) =>
      app
        .inject({ url: '/ip', remoteAddress, headers: { 'x-forwarded-for': '203.0.113.7' } })
        .then((r) => r.body);
    expect(await ip('172.18.0.2')).toBe('203.0.113.7');
    expect(await ip('198.51.100.4')).toBe('198.51.100.4');
  });
});

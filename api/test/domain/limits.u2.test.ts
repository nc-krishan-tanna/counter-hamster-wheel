import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { invite, signInWithPassword } from '../../src/identity/index.ts';
import { domainU2, type DomainU2 } from './u2-setup.ts';

/** NFR5.2, NFR5.5, NFR5.8: lockout, limits and refusal timing. */
describe('sign-in limits', () => {
  let f: DomainU2;
  beforeAll(async () => {
    f = await domainU2();
  });
  afterAll(() => f.close());

  const attempt = (email: string, password: string, ip = '10.0.0.1') =>
    signInWithPassword(f.deps, {
      organisationId: f.s.acme.organisationId,
      email,
      password,
      ip,
      headers: new Headers(),
    });

  it('signs in with the right password', async () => {
    const res = await attempt(f.s.acme.contributorEmail, f.s.acme.contributorPassword!);
    expect(res.status).toBe(200);
  });

  it('locks after 5 wrong passwords, even with the right one, the same way for unknown emails', async () => {
    for (const email of [f.s.acme.ownerEmail, 'nobody-here@x.example']) {
      for (let i = 0; i < 5; i += 1)
        expect((await attempt(email, 'wrong password!', `10.1.0.${i}`)).status).toBe(401);
      const sixth = await attempt(
        email,
        email === f.s.acme.ownerEmail ? f.s.acme.ownerPassword : 'x',
        '10.1.1.1',
      );
      expect(sixth.status).toBe(429);
      expect(Number(sixth.headers.get('retry-after'))).toBeGreaterThan(0);
    }
  });

  it('refuses the same way for a person of another organisation (BR1.3)', async () => {
    const res = await attempt(f.s.globex.ownerEmail, f.s.globex.ownerPassword, '10.2.0.1');
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: 'unauthenticated' });
  });

  it('limits password attempts per client address (30 in 15 minutes)', async () => {
    let last = 0;
    for (let i = 0; i < 31; i += 1)
      last = (await attempt(`spray-${i}@x.example`, 'nope', '10.9.9.9')).status;
    expect(last).toBe(429);
  }, 60_000);

  it('limits invitations to 100 per organisation per day', async () => {
    await f.su(
      `INSERT INTO rate_limit_counters (key, window_start, count)
       VALUES (encode(sha256(convert_to('invitation:' || $1, 'UTF8')), 'hex'), to_timestamp(floor(extract(epoch from now()) / 86400) * 86400), 100)`,
      [f.s.acme.organisationId],
    );
    await expect(
      invite(f.deps, f.admin, { email: 'limit@x.example', role: 'Reader' }),
    ).rejects.toMatchObject({ code: 'rate-limited' });
  });

  it('holds every refusal to at least 300 ms, known and unknown medians within 50 ms', async () => {
    const time = async (email: string, i: number) => {
      const start = performance.now();
      await attempt(email, 'wrong', `10.3.${i}.1`);
      return performance.now() - start;
    };
    const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    const known: number[] = [];
    const unknown: number[] = [];
    for (let i = 0; i < 50; i += 1) {
      known.push(await time(f.s.acme.contributorEmail, i));
      unknown.push(await time('ghost@x.example', i));
    }
    expect(Math.min(...known, ...unknown)).toBeGreaterThanOrEqual(295);
    expect(Math.abs(median(known) - median(unknown))).toBeLessThanOrEqual(50);
  }, 120_000);
});

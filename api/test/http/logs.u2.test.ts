import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { u2Api, type U2Api } from './u2-harness.ts';

/** NFR6.1, NFR13.5: marker strings in emails, names and reasons never reach logs, metrics or errors. */
describe('no personal data in logs', () => {
  let f: U2Api;
  const MARK = 'zqxmarker';
  beforeAll(async () => {
    f = await u2Api();
  });
  afterAll(() => f.close());

  it('keeps markers out of logs, metrics and error bodies', async () => {
    const admin = await f.ownerCookie('acme');
    const op = await f.operatorCookie();
    const bodies: string[] = [];
    const record = async (p: ReturnType<U2Api['call']>) => bodies.push((await p).body);
    await record(
      f.call({
        method: 'POST',
        url: '/api/auth/sign-in/email',
        headers: { 'content-type': 'application/json', origin: 'https://acme.localhost' },
        body: { email: `${MARK}@x.example`, password: MARK },
      }),
    );
    await record(
      f.call({
        method: 'POST',
        url: '/v1/invitations',
        cookie: admin,
        body: { email: f.s.globex.ownerEmail, role: 'Reader' },
      }),
    );
    await record(
      f.call({
        method: 'POST',
        url: '/v1/invitations',
        cookie: admin,
        body: { email: `${MARK}@x.example`, role: 'Owner' },
      }),
    );
    await record(
      f.call({
        method: 'POST',
        url: '/v1/groups',
        cookie: admin,
        body: { name: MARK, role: 'Reader', memberUserIds: ['nobody'] },
      }),
    );
    await record(
      f.call({
        method: 'PUT',
        url: `/operator/organisations/${f.s.globex.organisationId}/suspension`,
        host: 'operator.localhost',
        cookie: op,
        body: { reason: `${MARK} reason` },
      }),
    );
    await record(
      f.call({
        method: 'POST',
        url: '/v1/signup',
        host: 'localhost',
        body: {
          organisationName: MARK,
          address: 'admin',
          adminName: MARK,
          adminEmail: `${MARK}@x.example`,
        },
      }),
    );
    const metrics = await f.metrics.registry.metrics();
    for (const text of [...f.logs, metrics, ...bodies]) {
      expect(text).not.toContain(MARK);
      expect(text).not.toContain(f.s.globex.ownerEmail);
    }
    expect(f.logs.some((l) => l.includes('"code":"conflict"'))).toBe(true);
  });
});

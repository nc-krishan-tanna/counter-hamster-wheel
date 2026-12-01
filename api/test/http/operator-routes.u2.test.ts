import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { u2Api, type U2Api } from './u2-harness.ts';

const OP = 'operator.localhost';

/** C9 operator API (BR7.1 to BR7.8, NFR5.7). */
describe('operator routes', () => {
  let f: U2Api;
  let op: string;
  let itemId: string;
  beforeAll(async () => {
    f = await u2Api({ installMode: 'hosted' });
    op = await f.operatorCookie();
    const { insertApprovedItem } = await import('../../../test/fixtures.ts');
    itemId = (await insertApprovedItem(f.t, f.s.acme, { title: 'Acme pricing' })).itemId;
  });
  afterAll(() => f.close());

  const asOp = (method: string, url: string, body?: unknown) =>
    f.call({
      method: method as 'GET',
      url,
      host: OP,
      cookie: op,
      ...(body !== undefined ? { body } : {}),
    });

  it('refuses a correct password without the code, and a wrong code', async () => {
    const noCode = await f.call({
      method: 'POST',
      url: '/operator/sign-in',
      host: OP,
      body: { email: f.operator.email, password: f.operator.password },
    });
    expect(noCode.statusCode).toBe(422);
    const wrong = await f.call({
      method: 'POST',
      url: '/operator/sign-in',
      host: OP,
      body: { email: f.operator.email, password: f.operator.password, code: '000000' },
    });
    expect(wrong.statusCode).toBe(401);
  });

  it('lists organisations with counts only', async () => {
    const res = await asOp('GET', '/operator/organisations');
    expect(res.statusCode).toBe(200);
    expect(res.json().organisations.map((o: { address: string }) => o.address)).toEqual([
      'acme',
      'globex',
    ]);
    expect(JSON.stringify(res.json())).not.toContain('Acme pricing');
  });

  it('suspends and reactivates with a reason', async () => {
    const url = `/operator/organisations/${f.s.globex.organisationId}/suspension`;
    expect((await asOp('PUT', url, {})).json().code).toBe('reason-required');
    expect((await asOp('PUT', url, { reason: 'unpaid' })).statusCode).toBe(200);
    expect((await f.call({ url: '/v1/organisation/public', org: 'globex' })).json().code).toBe(
      'organisation-suspended',
    );
    expect((await asOp('DELETE', url, { reason: 'paid' })).statusCode).toBe(200);
    expect((await f.call({ url: '/v1/organisation/public', org: 'globex' })).statusCode).toBe(200);
  });

  it('support reads log before returning, and stay in their organisation', async () => {
    const opened = await asOp(
      'POST',
      `/operator/organisations/${f.s.acme.organisationId}/support-sessions`,
      { reason: 'ticket 1' },
    );
    expect(opened.statusCode).toBe(201);
    const sid = opened.json().supportSessionId;
    expect(
      (await asOp('GET', `/operator/support-sessions/${sid}/items?q=pricing`)).json().results,
    ).toHaveLength(1);
    expect(
      (await asOp('GET', `/operator/support-sessions/${sid}/items/${itemId}`)).json().title,
    ).toBe('Acme pricing');
    expect(
      (await asOp('GET', `/operator/support-sessions/${sid}/items/${itemId}/versions`)).statusCode,
    ).toBe(200);
    const admin = await f.ownerCookie('acme');
    const log = (await f.call({ url: '/v1/organisation/support-access', cookie: admin })).json()
      .entries;
    expect(log.map((e: { subjectRef: string }) => e.subjectRef)).toEqual([
      `history:${itemId}`,
      `item:${itemId}`,
      'search',
    ]);
  });

  it('refuses an organisation cookie at the operator address, and an operator cookie at an organisation', async () => {
    const admin = await f.ownerCookie('acme');
    expect(
      (await f.call({ url: '/operator/organisations', host: OP, cookie: admin })).statusCode,
    ).toBe(401);
    expect((await f.call({ url: '/v1/me', cookie: op })).statusCode).toBe(401);
  });

  it('locks after 5 wrong codes', async () => {
    for (let i = 0; i < 5; i += 1)
      await f.call({
        method: 'POST',
        url: '/operator/sign-in',
        host: OP,
        body: { email: f.operator.email, password: f.operator.password, code: '111111' },
      });
    const locked = await f.call({
      method: 'POST',
      url: '/operator/sign-in',
      host: OP,
      body: {
        email: f.operator.email,
        password: f.operator.password,
        code: await f.operator.code(),
      },
    });
    expect(locked.statusCode).toBe(429);
  });
});

describe('operator routes on a self-hosted install', () => {
  let f: U2Api;
  beforeAll(async () => {
    f = await u2Api({ installMode: 'self-hosted' });
  });
  afterAll(() => f.close());

  it('answers 404 for every operator route', async () => {
    expect(
      (await f.call({ method: 'POST', url: '/operator/sign-in', host: OP, body: {} })).statusCode,
    ).toBe(404);
    expect((await f.call({ url: '/operator/organisations', host: OP })).statusCode).toBe(404);
  });
});

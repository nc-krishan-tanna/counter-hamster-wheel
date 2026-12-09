import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { u8Api, type U8Api } from './harness.ts';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const counterKey = (rule: string, value: string) => sha256(`${rule}:${value.toLowerCase()}`);
const SEALED = { keyVersion: 1, nonce: 'n', ciphertext: 'c', authTag: 't' };

/**
 * U11 NFR5.24, BR5.6 (U8 change): Graph checks the callback address while the subscription is
 * being created, before the worker reports back, so plan() stores the new token as pending and
 * the push route answers that handshake.
 */
describe('pending push tokens and the handshake', () => {
  let f: U8Api;
  let c: string;
  const org = () => f.s.acme.organisationId;

  beforeAll(async () => {
    f = await u8Api({ garage: false });
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
    c = await f.connect('acme', `tok-${randomUUID()}`);
  });

  const plan = async () =>
    (await f.ingestion.push.plan(org(), c, false)) as { action: string; pushToken: string };
  const sub = () => f.row('push_subscriptions', { connection_id: c });
  const record = (body: Record<string, unknown>) =>
    f.ingestion.push.record(org(), c, body as never);
  const subscribedBody = (pushToken: string, subscriptionId = 'sub-new') => ({
    status: 'subscribed',
    pushToken,
    subscriptionId,
    expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    sealedSecret: SEALED,
  });
  /** An active subscription due for renewal, under `old-token`. */
  async function due() {
    await f.su(
      `INSERT INTO push_subscriptions (connection_id, organisation_id, token_hash, provider_subscription_id, sealed_secret, expires_at)
       VALUES ($1, $2, $3, 'sub-old', $4, now() + interval '2 hours')`,
      [c, org(), sha256('old-token'), JSON.stringify(SEALED)],
    );
  }
  const push = (token: string, o: { query?: string; body?: string; type?: string } = {}) =>
    f.call({
      method: 'POST',
      url: `/v1/connector-push/${token}${o.query ?? ''}`,
      host: 'localhost',
      ...(o.body !== undefined ? { payload: o.body } : {}),
      headers: {
        'x-forwarded-for': '203.0.113.11',
        ...(o.type ? { 'content-type': o.type } : {}),
      },
    });

  it('plan() for subscribe stores the new token hash as pending', async () => {
    const p = await plan();
    expect(p.action).toBe('subscribe');
    expect(await sub()).toMatchObject({
      token_hash: null,
      pending_token_hash: sha256(p.pushToken),
      provider_subscription_id: null,
    });
  });

  it('plan() for renew stores pending; the active token, id and secret stay', async () => {
    await due();
    const p = await plan();
    expect(p.action).toBe('renew');
    expect(await sub()).toMatchObject({
      token_hash: sha256('old-token'),
      pending_token_hash: sha256(p.pushToken),
      provider_subscription_id: 'sub-old',
      sealed_secret: SEALED,
    });
  });

  it('a handshake to a pending token, with no body or a text/plain body, gets the echo and queues nothing', async () => {
    const { pushToken } = await plan();
    const bare = await push(pushToken, { query: '?validationToken=Generated%20token%201' });
    expect(bare.statusCode).toBe(200);
    expect(bare.headers['content-type']).toMatch(/^text\/plain/);
    expect(bare.body).toBe('Generated token 1');
    const plain = await push(pushToken, {
      query: '?validationToken=generated-2',
      body: '',
      type: 'text/plain',
    });
    expect(plain.statusCode).toBe(200);
    expect(plain.body).toBe('generated-2');
    expect(await f.jobs('connection.sync')).toEqual([]);
    const keys = (await f.su(`SELECT key FROM rate_limit_counters`)).rows.map((r) => r.key);
    expect(keys).toContain(counterKey('connector_push_token', sha256(pushToken)));
  });

  it('the route passes at most 10 query keys, as strings', async () => {
    const { pushToken } = await plan();
    const many = Array.from({ length: 12 }, (_, n) => `k${n}=v`).join('&');
    // validationToken is the 12th key, so it is not passed and nothing is echoed.
    const res = await push(pushToken, { query: `?${many}&validationToken=x` });
    expect(res.statusCode).toBe(202);
    expect(res.body).not.toBe('x');
  });

  it('a notification to a pending token gets 202, queues nothing and records no push', async () => {
    const { pushToken } = await plan();
    const res = await push(pushToken, { body: '{}', type: 'application/json' });
    expect(res.statusCode).toBe(202);
    expect(await f.jobs('connection.sync')).toEqual([]);
    expect((await sub())?.last_push_at).toBeNull();
  });

  it('a pending token older than 10 minutes is unknown: 202 and no echo', async () => {
    const { pushToken } = await plan();
    await f.su(
      `UPDATE push_subscriptions SET pending_since = now() - interval '11 minutes' WHERE connection_id = $1`,
      [c],
    );
    const res = await push(pushToken, { query: '?validationToken=late' });
    expect(res.statusCode).toBe(202);
    expect(res.body).not.toBe('late');
  });

  it('subscribed makes the pending token active; failed after a first subscribe leaves no row', async () => {
    const a = await plan();
    await record(subscribedBody(a.pushToken));
    expect(await sub()).toMatchObject({
      token_hash: sha256(a.pushToken),
      pending_token_hash: null,
      provider_subscription_id: 'sub-new',
    });
    await f.su(`DELETE FROM push_subscriptions WHERE connection_id = $1`, [c]);
    const b = await plan();
    await record({ status: 'failed', code: 'unavailable', pushToken: b.pushToken });
    expect(await sub()).toBeUndefined();
  });

  it('failed after a renew leaves the active row, id and secret; the next plan renews again so its fallback subscribes afresh', async () => {
    await due();
    const p = await plan();
    await record({ status: 'failed', code: 'unavailable', pushToken: p.pushToken });
    expect(await sub()).toMatchObject({
      token_hash: sha256('old-token'),
      pending_token_hash: null,
      provider_subscription_id: 'sub-old',
      sealed_secret: SEALED,
    });
    const next = await plan();
    expect(next).toMatchObject({
      action: 'renew',
      callbackUrl: expect.stringContaining(next.pushToken),
    });
  });

  it('renewed clears its pending token and keeps the active one', async () => {
    await due();
    const p = await plan();
    await record({ status: 'renewed', expiresAt: null, pushToken: p.pushToken });
    expect(await sub()).toMatchObject({
      token_hash: sha256('old-token'),
      pending_token_hash: null,
    });
  });

  it('two overlapping plans never leave a token Graph was not given active', async () => {
    const a = await plan();
    const b = await plan();
    // Worker A's subscribe went through with token A; worker B's failed.
    await record(subscribedBody(a.pushToken, 'sub-a'));
    await record({ status: 'failed', code: 'unavailable', pushToken: b.pushToken });
    expect(await sub()).toMatchObject({
      token_hash: sha256(a.pushToken),
      pending_token_hash: null,
      provider_subscription_id: 'sub-a',
    });
  });
});

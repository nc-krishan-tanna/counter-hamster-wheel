import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sealedToJson, sealKey } from '@ce/db/ai-key-seal';
import { u8Api, type U8Api } from './harness.ts';

const MARKER = 'U8-MARKER-DO-NOT-LOG';
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
/** The counter key `rate-limits.ts` uses for a rule and value. */
const counterKey = (rule: string, value: string) => sha256(`${rule}:${value.toLowerCase()}`);

/** W7 (BR3.3; security design, Push intake; NFR5.6): `POST /v1/connector-push/{pushToken}`. */
describe('push intake', () => {
  let f: U8Api;

  beforeAll(async () => {
    f = await u8Api();
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
    await f.kind();
  });

  /** A connection with a push subscription whose signing secret is `secret`. */
  async function subscribed(o: { state?: 'active' | 'disabled' | 'removed' } = {}) {
    const id = await f.connection('acme', { state: o.state ?? 'active' });
    const token = randomBytes(32).toString('base64url');
    const sealed = sealedToJson(
      sealKey(f.keyring, 'generated-secret', {
        organisationId: f.s.acme.organisationId,
        credentialId: `push:${id}`,
      }),
    );
    await f.su(
      `INSERT INTO push_subscriptions (connection_id, organisation_id, token_hash, provider_subscription_id, sealed_secret)
       VALUES ($1, $2, $3, 'sub-1', $4)`,
      [id, f.s.acme.organisationId, sha256(token), JSON.stringify(sealed)],
    );
    return { id, token };
  }
  const push = (
    token: string,
    o: {
      signature?: string;
      body?: string | Buffer;
      headers?: Record<string, string>;
      ip?: string;
    } = {},
  ) =>
    f.call({
      method: 'POST',
      url: `/v1/connector-push/${token}`,
      host: 'localhost',
      payload: o.body ?? `{"change":"${MARKER}"}`,
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': o.ip ?? '203.0.113.7',
        ...(o.signature ? { 'x-test-signature': o.signature } : {}),
        ...o.headers,
      },
    });
  const counters = async () =>
    (await f.su(`SELECT key, count FROM rate_limit_counters`)).rows as {
      key: string;
      count: number;
    }[];

  describe('valid push', () => {
    it('queues one sync with trigger push and answers within 2 seconds', async () => {
      const { id, token } = await subscribed();
      const started = Date.now();
      const res = await push(token, { signature: 'generated-secret' });
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(res.statusCode).toBe(202);
      await push(token, { signature: 'generated-secret' });
      expect((await f.jobs('connection.sync')).map((j) => j.payload)).toEqual([
        { connectionId: id, trigger: 'push' },
      ]);
      expect(
        (await f.row('push_subscriptions', { connection_id: id }))?.last_push_at,
      ).toBeInstanceOf(Date);
    });
  });

  describe('invalid push', () => {
    it('a bad signature gets 401 and queues nothing', async () => {
      const { token } = await subscribed();
      expect((await push(token, { signature: 'wrong' })).statusCode).toBe(401);
      expect(await f.jobs('connection.sync')).toEqual([]);
    });

    it('unknown, disabled, removed and suspended tokens get the same 202 and write no per-token counter', async () => {
      const disabled = await subscribed({ state: 'disabled' });
      const removed = await subscribed({ state: 'removed' });
      const unknown = randomBytes(32).toString('base64url');
      const answers = [];
      for (const t of [unknown, disabled.token, removed.token])
        answers.push(await push(t, { signature: 'generated-secret' }));
      const suspended = await subscribed();
      await f.su(`UPDATE organisations SET status = 'suspended' WHERE organisation_id = $1`, [
        f.s.acme.organisationId,
      ]);
      try {
        answers.push(await push(suspended.token, { signature: 'generated-secret' }));
      } finally {
        await f.su(`UPDATE organisations SET status = 'active' WHERE organisation_id = $1`, [
          f.s.acme.organisationId,
        ]);
      }
      for (const a of answers) {
        expect(a.statusCode).toBe(202);
        expect(a.body).toBe(answers[0]!.body);
      }
      expect(await f.jobs('connection.sync')).toEqual([]);
      const keys = (await counters()).map((c) => c.key);
      for (const t of [unknown, disabled.token, removed.token, suspended.token])
        expect(keys).not.toContain(counterKey('connector_push_token', sha256(t)));
    });

    it('over 600 a minute per address gets 429', async () => {
      const { token } = await subscribed();
      await push(token, { signature: 'generated-secret', ip: '203.0.113.50' });
      await f.su(`UPDATE rate_limit_counters SET count = 600 WHERE key = $1`, [
        counterKey('connector_push_ip', '203.0.113.50'),
      ]);
      expect(
        (await push(token, { signature: 'generated-secret', ip: '203.0.113.50' })).statusCode,
      ).toBe(429);
    });

    it('over 60 a minute per token gets 429', async () => {
      const { token } = await subscribed();
      await push(token, { signature: 'generated-secret', ip: '203.0.113.60' });
      await f.su(`UPDATE rate_limit_counters SET count = 60 WHERE key = $1`, [
        counterKey('connector_push_token', sha256(token)),
      ]);
      expect(
        (await push(token, { signature: 'generated-secret', ip: '203.0.113.61' })).statusCode,
      ).toBe(429);
    });

    it('a body over 1 MB gets 413', async () => {
      const { token } = await subscribed();
      const res = await push(token, {
        signature: 'generated-secret',
        body: Buffer.alloc(1024 * 1024 + 1, 0x61),
        headers: { 'content-type': 'application/octet-stream' },
      });
      expect(res.statusCode).toBe(413);
    });
  });

  describe('handshake and logs', () => {
    it('answers the challenge handshake', async () => {
      const { token } = await subscribed();
      const res = await push(token, {
        signature: 'generated-secret',
        headers: { 'x-test-challenge': 'generated-challenge' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toMatch(/^text\/plain/);
      expect(res.body).toBe('generated-challenge');
    });

    it('the body appears in no log line', async () => {
      const { token } = await subscribed();
      f.logs.length = 0;
      await push(token, { signature: 'generated-secret' });
      await push(token, { signature: 'wrong' });
      await push(randomBytes(32).toString('base64url'));
      expect(f.logs.join('\n')).not.toContain(MARKER);
      expect(f.logs.join('\n')).not.toContain(token);
    });
  });
});

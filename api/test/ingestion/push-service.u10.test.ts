import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { u8Api, type U8Api } from './harness.ts';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** U10 BR5.7 (additive to U8 W6): a due renewal also carries what a fresh subscribe needs. */
describe('push-service plan() for a due renewal', () => {
  let f: U8Api;

  beforeAll(async () => {
    f = await u8Api({ garage: false });
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
  });

  it('returns the scopes, a new push token and its callback URL beside the old subscription', async () => {
    const scopes = [{ scopeId: 'folder-1', kind: 'folder', label: 'Generated folder' }];
    const id = await f.connect('acme', `tok-${randomUUID()}`, { scopes });
    await f.su(
      `INSERT INTO push_subscriptions (connection_id, organisation_id, token_hash, provider_subscription_id, sealed_secret, expires_at)
       VALUES ($1, $2, $3, 'sub-old', '{}', now() + interval '2 hours')`,
      [id, f.s.acme.organisationId, sha256('old-token')],
    );
    const plan = await f.ingestion.push.plan(f.s.acme.organisationId, id, false);
    expect(plan).toMatchObject({
      action: 'renew',
      subscriptionId: 'sub-old',
      scopes,
      pushToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    });
    const { pushToken, callbackUrl } = plan as { pushToken: string; callbackUrl: string };
    expect(callbackUrl).toBe(`https://ce.example.org/v1/connector-push/${pushToken}`);
    // A new token every time, never the stored one.
    const again = (await f.ingestion.push.plan(f.s.acme.organisationId, id, false)) as {
      pushToken: string;
    };
    expect(again.pushToken).not.toBe(pushToken);
    expect(sha256(pushToken)).not.toBe(sha256('old-token'));
  });
});

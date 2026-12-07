import { beforeEach, describe, expect, it } from 'vitest';
import { createGoogleConnector } from '../../src/google/index.ts';
import { READ_ONLY_SCOPES } from '../../src/google/manifest.ts';
import { clearTokenCache, tokenCacheSize } from '../../src/google/token.ts';
import { ERROR_BODY_MARKER } from './fake-google.ts';
import { ALICE, credentials, ctxOf, world } from './helpers.ts';

const connector = createGoogleConnector();

async function refusal(fake: ReturnType<typeof world>, creds = credentials()) {
  const error: unknown = await connector.testConnection(creds, ctxOf(fake)).then(
    () => new Error('expected a refusal'),
    (e: unknown) => e,
  );
  expect(error).toMatchObject({ code: 'auth-expired' });
  expect((error as Error).message).not.toContain(ERROR_BODY_MARKER);
  return (error as Error).message;
}

/** W1 testConnection (AC1.1.1, AC1.1.3, BR1.2, BR1.3, NFR14.2). */
describe('testConnection', () => {
  beforeEach(() => clearTokenCache());

  it('returns the customer id as externalAccountId, always with a fresh token', async () => {
    const fake = world();
    const ctx = ctxOf(fake);
    expect(await connector.testConnection(credentials(), ctx)).toEqual({
      externalAccountId: fake.customerId,
    });
    await connector.testConnection(credentials(), ctx);
    expect(fake.requests.filter((r) => r.path === '/token')).toHaveLength(2);
    expect(tokenCacheSize()).toBe(0);
    expect(fake.requests.at(-1)?.url).toBe(
      'https://admin.googleapis.com/admin/directory/v1/customers/my_customer',
    );
  });

  it('refused delegation names the scopes to allow', async () => {
    const fake = world();
    fake.delegationRefused = true;
    expect(await refusal(fake)).toBe(
      `domain-wide delegation is not allowed for these scopes: ${READ_ONLY_SCOPES.join(', ')}`,
    );
  });

  it('an unknown admin email says so', async () => {
    expect(await refusal(world(), credentials({ admin: 'nobody@example-one.test' }))).toBe(
      'Google does not know the admin email, or it is not in this Workspace',
    );
  });

  it('a deleted key says so', async () => {
    const fake = world();
    fake.deletedKeys.add('generated-key-1');
    expect(await refusal(fake)).toBe('the service account key was refused or deleted');
  });

  it('an admin email that is not a super admin says so', async () => {
    expect(await refusal(world(), credentials({ admin: ALICE }))).toBe(
      'the admin email is not a Workspace super admin',
    );
  });

  it('a key that is not a service account key says so, without calling Google', async () => {
    const fake = world();
    expect(await refusal(fake, { serviceAccountKey: '{}', adminEmail: ALICE })).toBe(
      'the key file is not a Google service account key',
    );
    expect(fake.requests).toEqual([]);
  });
});

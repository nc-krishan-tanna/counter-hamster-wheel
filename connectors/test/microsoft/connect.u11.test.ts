import { beforeEach, describe, expect, it } from 'vitest';
import { createMicrosoftConnector } from '../../src/microsoft/index.ts';
import { clearTokenCache } from '../../src/microsoft/token.ts';
import { TENANT } from './fake-microsoft.ts';
import { SECRET_MARKER, credentials, ctxOf, world } from './helpers.ts';

const connector = createMicrosoftConnector();
const failure = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as Error,
  );

/** testConnection (W1; AC1.2.1, AC1.2.3, BR1.2, BR1.3, NFR5.21, NFR14.5). */
describe('testConnection', () => {
  beforeEach(() => clearTokenCache());

  it('with every permission returns the tenant id after one page of users, in at most 3 requests', async () => {
    const fake = world();
    expect(await connector.testConnection(credentials(), ctxOf(fake))).toEqual({
      externalAccountId: TENANT,
    });
    expect(fake.requests.length).toBeLessThanOrEqual(3);
    expect(fake.graphRequests().map((r) => r.path)).toEqual(['/v1.0/users']);
  });

  it('always mints a fresh token, even when one is cached', async () => {
    const fake = world();
    await connector.describeScopes(credentials(), ctxOf(fake));
    const before = fake.tokenRequests().length;
    await connector.testConnection(credentials(), ctxOf(fake));
    await connector.testConnection(credentials(), ctxOf(fake));
    expect(fake.tokenRequests().length).toBe(before + 2);
  });

  it('names each missing permission (consent withdrawn, AC1.2.3)', async () => {
    const fake = world();
    fake.roles = fake.roles.filter((r) => r !== 'Chat.Read.All' && r !== 'Sites.Read.All');
    expect(await failure(connector.testConnection(credentials(), ctxOf(fake)))).toMatchObject({
      code: 'auth-expired',
      message: 'admin consent is missing for: Sites.Read.All, Chat.Read.All',
    });
    expect(fake.graphRequests()).toHaveLength(0);
  });

  it('unknown tenant, unknown app and a refused or expired secret give their BR1.3 messages', async () => {
    const fake = world();
    const other = '99999999-8888-4777-8666-555555555555';
    expect(
      await failure(connector.testConnection(credentials({ tenantId: other }), ctxOf(fake))),
    ).toMatchObject({ code: 'auth-expired', message: 'Microsoft does not know this tenant id' });
    expect(
      await failure(connector.testConnection(credentials({ clientId: other }), ctxOf(fake))),
    ).toMatchObject({ message: 'this client id is not an app in the tenant' });
    const refused = await failure(
      connector.testConnection(credentials({ clientSecret: `${SECRET_MARKER}-old` }), ctxOf(fake)),
    );
    expect(refused).toMatchObject({ message: 'the client secret was refused or has expired' });
    fake.fail('/oauth2/v2.0/token', { status: 401, errorNo: 7000222 });
    expect(await failure(connector.testConnection(credentials(), ctxOf(fake)))).toMatchObject({
      message: 'the client secret was refused or has expired',
    });
  });

  it('refuses a token issued for another tenant (NFR14.5)', async () => {
    const fake = world();
    fake.tokenTenant = '12121212-3434-4565-8787-909090909090';
    expect(await failure(connector.testConnection(credentials(), ctxOf(fake)))).toMatchObject({
      code: 'auth-expired',
      message: 'Microsoft issued the token for another tenant',
    });
  });

  it('refuses credentials of the wrong shape before any request', async () => {
    const fake = world();
    expect(
      await failure(connector.testConnection(credentials({ tenantId: 'contoso' }), ctxOf(fake))),
    ).toMatchObject({ code: 'auth-expired', message: 'the tenant id is not a GUID' });
    expect(fake.requests).toHaveLength(0);
  });
});

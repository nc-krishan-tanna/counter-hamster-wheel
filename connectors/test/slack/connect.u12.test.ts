import { describe, expect, it } from 'vitest';
import { createSlackConnector } from '../../src/slack/index.ts';
import { ALL_SCOPES, TEAM } from './fake-slack.ts';
import { credentials, ctxOf, world } from './helpers.ts';

const connector = createSlackConnector();
const failure = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as Error & { code: string },
  );

/** testConnection (W1; AC1.3.1, AC1.3.3, BR1.2, BR1.3, NFR14.6). */
describe('testConnection', () => {
  it('with all six permissions returns the team id in at most 2 requests', async () => {
    const fake = world();
    expect(await connector.testConnection(credentials(), ctxOf(fake))).toEqual({
      externalAccountId: TEAM,
    });
    expect(fake.requests.length).toBeLessThanOrEqual(2);
    expect(fake.methods()).toEqual(['auth.test']);
  });

  it('names each missing permission', async () => {
    const fake = world();
    fake.scopes = ALL_SCOPES.filter((s) => s !== 'groups:history' && s !== 'channels:join');
    expect(await failure(connector.testConnection(credentials(), ctxOf(fake)))).toMatchObject({
      code: 'auth-expired',
      message: 'the app is missing: groups:history, channels:join; add them and reinstall it',
    });
  });

  it('with no x-oauth-scopes header names all six rather than passing', async () => {
    const fake = world();
    fake.scopes = null;
    expect(await failure(connector.testConnection(credentials(), ctxOf(fake)))).toMatchObject({
      code: 'auth-expired',
      message: `the app is missing: ${ALL_SCOPES.join(', ')}; add them and reinstall it`,
    });
  });

  it('extra granted permissions are fine', async () => {
    const fake = world();
    fake.scopes = [...ALL_SCOPES, 'chat:write'];
    await expect(connector.testConnection(credentials(), ctxOf(fake))).resolves.toEqual({
      externalAccountId: TEAM,
    });
  });

  it("refuses an Enterprise Grid install with BR1.2's message", async () => {
    const fake = world();
    fake.enterprise = true;
    expect(await failure(connector.testConnection(credentials(), ctxOf(fake)))).toMatchObject({
      code: 'not-supported',
      message: 'install the app in one workspace',
    });
  });

  it("a revoked token gives AC1.3.3's message", async () => {
    const fake = world();
    fake.revoked = true;
    expect(await failure(connector.testConnection(credentials(), ctxOf(fake)))).toMatchObject({
      code: 'auth-expired',
      message:
        'Slack refused the bot token: it was revoked, or the app was removed from the workspace',
    });
  });

  it('a bad token or secret shape is refused with no request', async () => {
    const fake = world();
    expect(
      await failure(connector.testConnection(credentials({ botToken: 'xoxp-1' }), ctxOf(fake))),
    ).toMatchObject({
      code: 'auth-expired',
    });
    expect(
      await failure(connector.testConnection(credentials({ signingSecret: 'short' }), ctxOf(fake))),
    ).toMatchObject({
      code: 'auth-expired',
    });
    expect(fake.requests).toEqual([]);
  });
});

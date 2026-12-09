import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadRegistry, registryEntries } from '../../src/registry.ts';
import { REQUIRED_PERMISSIONS } from '../../src/slack/manifest.ts';

const appManifest = JSON.parse(
  readFileSync(new URL('../../docs/slack-app-manifest.json', import.meta.url), 'utf8'),
) as {
  oauth_config: { scopes: { bot: string[]; user?: string[] } };
  settings: {
    event_subscriptions: { request_url: string; bot_events: string[]; user_events?: string[] };
    org_deploy_enabled: boolean;
    socket_mode_enabled: boolean;
  };
  features: { bot_user: { display_name: string } };
};

/** BR1.1, BR1.4, NFR12.17, NFR5.27: the kind in the registry, and the published app manifest. */
describe('slack in the registry', () => {
  it('is listed once, with or without the test flag', () => {
    for (const testFlag of [false, true])
      expect(
        registryEntries({ testFlag }).filter((c) => c.manifest.kindId === 'slack'),
      ).toHaveLength(1);
  });

  it('passes the start-up contract check as a hand-set-up webhook kind with channel scopes', () => {
    const loaded = loadRegistry({ testFlag: false });
    expect(loaded.refused).toEqual([]);
    expect(loaded.available.find((c) => c.manifest.kindId === 'slack')?.manifest).toEqual({
      kindId: 'slack',
      displayName: 'Slack',
      contractVersion: 1,
      scopeKinds: ['channel'],
      credentialFields: [
        { name: 'botToken', label: 'Bot user OAuth token', secret: true },
        { name: 'signingSecret', label: 'Signing secret', secret: true },
      ],
      pushMode: 'webhook',
      pushSetup: 'manual',
    });
  });

  it('asks for exactly the BR1.4 permissions, frozen', () => {
    expect([...REQUIRED_PERMISSIONS]).toEqual([
      'channels:read',
      'groups:read',
      'channels:history',
      'groups:history',
      'users:read',
      'channels:join',
    ]);
    expect(Object.isFrozen(REQUIRED_PERMISSIONS)).toBe(true);
  });

  it('publishes an app manifest with exactly those bot scopes and the two bot events, as a one-workspace app', () => {
    expect([...appManifest.oauth_config.scopes.bot].sort()).toEqual(
      [...REQUIRED_PERMISSIONS].sort(),
    );
    expect(appManifest.oauth_config.scopes.user ?? []).toEqual([]);
    expect(appManifest.settings.event_subscriptions.bot_events.sort()).toEqual([
      'message.channels',
      'message.groups',
    ]);
    expect(appManifest.settings.event_subscriptions.user_events ?? []).toEqual([]);
    expect(appManifest.settings.event_subscriptions.request_url).toMatch(
      /^https:\/\/[^/]+\.example\/v1\/connector-push\//,
    );
    expect(appManifest.settings.org_deploy_enabled).toBe(false);
    expect(appManifest.settings.socket_mode_enabled).toBe(false);
    expect(appManifest.features.bot_user.display_name).toBeTruthy();
  });
});

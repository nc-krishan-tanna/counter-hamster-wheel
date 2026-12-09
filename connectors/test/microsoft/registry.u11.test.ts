import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadRegistry, registryEntries } from '../../src/registry.ts';

/** BR1.1, NFR12.11: the kind is listed once and passes U8's start-up contract check. */
describe('microsoft-365 in the registry', () => {
  it('is listed once, with or without the test flag', () => {
    for (const testFlag of [false, true])
      expect(
        registryEntries({ testFlag }).filter((c) => c.manifest.kindId === 'microsoft-365'),
      ).toHaveLength(1);
  });

  it('passes the start-up contract check as a webhook kind with folder, channel and meeting scopes', () => {
    const loaded = loadRegistry({ testFlag: false });
    expect(loaded.refused).toEqual([]);
    const microsoft = loaded.available.find((c) => c.manifest.kindId === 'microsoft-365');
    expect(microsoft?.manifest).toEqual({
      kindId: 'microsoft-365',
      displayName: 'Microsoft 365',
      contractVersion: 1,
      scopeKinds: ['folder', 'channel', 'meeting'],
      credentialFields: [
        { name: 'tenantId', label: 'Directory (tenant) ID', secret: false },
        { name: 'clientId', label: 'Application (client) ID', secret: false },
        { name: 'clientSecret', label: 'Client secret', secret: true },
      ],
      pushMode: 'webhook',
    });
  });

  it('pins both runtime dependencies to exact versions', () => {
    const pkg = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { dependencies: Record<string, string> };
    for (const name of ['@azure/msal-node', 'html-to-text'])
      expect(pkg.dependencies[name]).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

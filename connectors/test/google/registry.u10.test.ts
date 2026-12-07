import { describe, expect, it } from 'vitest';
import { loadRegistry, registryEntries } from '../../src/registry.ts';

/** BR1.1, NFR12.7: the kind is listed once and passes U8's start-up contract check. */
describe('google-workspace in the registry', () => {
  it('is listed once, with or without the test flag', () => {
    for (const testFlag of [false, true])
      expect(
        registryEntries({ testFlag }).filter((c) => c.manifest.kindId === 'google-workspace'),
      ).toHaveLength(1);
  });

  it('passes the start-up contract check as a webhook kind with folder and meeting scopes', () => {
    const loaded = loadRegistry({ testFlag: false });
    expect(loaded.refused).toEqual([]);
    const google = loaded.available.find((c) => c.manifest.kindId === 'google-workspace');
    expect(google?.manifest).toEqual({
      kindId: 'google-workspace',
      displayName: 'Google Workspace',
      contractVersion: 1,
      scopeKinds: ['folder', 'meeting'],
      credentialFields: [
        { name: 'serviceAccountKey', label: 'Service account key (JSON)', secret: true },
        { name: 'adminEmail', label: 'Admin email the service account acts as', secret: false },
      ],
      pushMode: 'webhook',
    });
  });
});

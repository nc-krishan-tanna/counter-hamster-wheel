import { describe, expect, it } from 'vitest';
import { CHATGPT_KIND, createChatGptConnector } from '../../src/chatgpt/index.ts';
import { checkRegistry } from '../../src/check.ts';
import { ConnectorError, type CallContext, type Connector } from '../../src/contract.ts';
import { loadRegistry, registryEntries } from '../../src/registry.ts';

const requests: unknown[] = [];
const ctx: CallContext = {
  fetch: (async (...args: unknown[]) => {
    requests.push(args);
    throw new Error('no request');
  }) as typeof fetch,
  signal: new AbortController().signal,
};

/** U13 BR1.1 (as decided: export upload only), C4 additive change, U8 start-up check. */
describe('ChatGPT projects connector: manifest, operations and registry', () => {
  const connector = createChatGptConnector();

  it('declares the export-only manifest', () => {
    expect(connector.manifest).toEqual({
      kindId: 'chatgpt-projects',
      displayName: 'ChatGPT projects',
      contractVersion: 1,
      scopeKinds: ['project'],
      credentialFields: [],
      pushMode: 'none',
      exportImport: {
        label: 'ChatGPT data export (.zip)',
        mediaTypes: ['application/zip'],
        maxBytes: 209_715_200,
      },
    });
    expect(CHATGPT_KIND).toBe('chatgpt-projects');
  });

  it('testConnection gives a null account, and the listings give nothing, with no request', async () => {
    expect(await connector.testConnection({}, ctx)).toEqual({ externalAccountId: null });
    expect(await connector.describeScopes({}, ctx)).toEqual([]);
    expect(
      await connector.listChanges(
        { credentials: {}, scopes: [], cursor: null, pageSize: 100 },
        ctx,
      ),
    ).toEqual({ changes: [], nextCursor: null, hasMore: false });
    const error = await connector
      .fetchDocument({ credentials: {}, externalId: 'conv:c-1:2026-12-01' }, ctx)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConnectorError);
    expect(error).toMatchObject({ code: 'not-supported' });
    expect(requests).toEqual([]);
  });

  it('is listed once in the registry and passes the start-up check', () => {
    expect(
      registryEntries({ testFlag: false }).filter((c) => c.manifest.kindId === CHATGPT_KIND),
    ).toHaveLength(1);
    const loaded = loadRegistry({ testFlag: true });
    expect(loaded.refused).toEqual([]);
    expect(loaded.available.map((c) => c.manifest.kindId)).toContain(CHATGPT_KIND);
  });

  it('the start-up check refuses a kind declaring exportImport without readExport', () => {
    const broken: Connector = { ...createChatGptConnector(), readExport: undefined };
    delete broken.readExport;
    const result = checkRegistry([broken]);
    expect(result.available).toEqual([]);
    expect(result.refused).toEqual([
      { kindId: CHATGPT_KIND, reason: expect.stringContaining('exportImport needs readExport') },
    ]);
  });

  it('the start-up check refuses a malformed exportImport', () => {
    const c = createChatGptConnector();
    const broken: Connector = {
      ...c,
      manifest: { ...c.manifest, exportImport: { label: '', mediaTypes: [], maxBytes: 0 } },
    };
    expect(checkRegistry([broken]).refused[0]?.reason).toMatch(/exportImport/);
  });
});

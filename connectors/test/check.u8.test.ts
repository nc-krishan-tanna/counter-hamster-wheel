import { describe, expect, it } from 'vitest';
import { checkDocument, checkRegistry } from '../src/check.ts';
import { CONTRACT_VERSION, MAX_TEXT_CHARS, type Connector } from '../src/contract.ts';

/** BR1.1, BR1.2, AC1.8.2: the start-up check of registry entries and of fetched documents. */
const valid = (
  over: Partial<Connector['manifest']> = {},
  ops: Partial<Connector> = {},
): Connector => ({
  manifest: {
    kindId: 'generated-kind',
    displayName: 'Generated kind',
    contractVersion: CONTRACT_VERSION,
    scopeKinds: ['folder'],
    credentialFields: [{ name: 'token', label: 'Access token', secret: true }],
    pushMode: 'none',
    ...over,
  },
  describeScopes: async () => [],
  testConnection: async () => ({ externalAccountId: 'acct' }),
  listChanges: async () => ({ changes: [], nextCursor: null, hasMore: false }),
  fetchDocument: async () => {
    throw new Error('not used');
  },
  ...ops,
});

const reasonFor = (entry: unknown) => {
  const result = checkRegistry([entry]);
  expect(result.available).toEqual([]);
  expect(result.refused).toHaveLength(1);
  return result.refused[0]!.reason;
};

describe('checkRegistry', () => {
  it('accepts a valid entry', () => {
    const entry = valid();
    expect(checkRegistry([entry])).toEqual({ available: [entry], refused: [] });
  });

  it('refuses a missing or malformed kindId with a plain reason', () => {
    expect(reasonFor(valid({ kindId: undefined as unknown as string }))).toMatch(
      /kindId is missing/,
    );
    for (const bad of ['Upper-Case', 'ab', 'has space', 'trailing-', `k${'x'.repeat(40)}`])
      expect(reasonFor(valid({ kindId: bad }))).toMatch(/kindId .* lowercase kebab-case, 3 to 40/);
    expect(reasonFor(null)).toMatch(/not a connector/);
  });

  it('refuses a duplicate kindId, keeping the first', () => {
    const first = valid();
    const result = checkRegistry([first, valid()]);
    expect(result.available).toEqual([first]);
    expect(result.refused).toEqual([
      { kindId: 'generated-kind', reason: expect.stringMatching(/already taken/) },
    ]);
  });

  it('refuses an unsupported contractVersion', () => {
    expect(reasonFor(valid({ contractVersion: 99 }))).toMatch(
      /contractVersion 99 is not supported/,
    );
  });

  it('refuses each missing required operation, naming it', () => {
    for (const op of ['describeScopes', 'testConnection', 'listChanges', 'fetchDocument'] as const)
      expect(reasonFor({ ...valid(), [op]: undefined })).toContain(
        `the operation ${op} is missing`,
      );
  });

  it('refuses webhook push without its four operations, and listen push without listen', () => {
    const reason = reasonFor(
      valid(
        { pushMode: 'webhook' },
        { subscribe: async () => ({ subscriptionId: 's', expiresAt: null, secret: 'x' }) },
      ),
    );
    expect(reason).toMatch(/push mode webhook needs subscribe, renew, unsubscribe and verifyPush/);
    expect(reason).toMatch(/missing: renew, unsubscribe, verifyPush/);
    expect(reasonFor(valid({ pushMode: 'listen' }))).toMatch(/push mode listen needs listen/);
    const listener = valid({ pushMode: 'listen' }, { listen: async () => undefined });
    expect(checkRegistry([listener]).available).toEqual([listener]);
  });

  it('refuses invalid scopeKinds or credentialFields', () => {
    expect(reasonFor(valid({ scopeKinds: ['drive' as never] }))).toMatch(/scopeKinds is not valid/);
    expect(reasonFor(valid({ scopeKinds: [] }))).toMatch(/scopeKinds is not valid/);
    expect(
      reasonFor(valid({ credentialFields: [{ name: '', label: 'x', secret: true }] })),
    ).toMatch(/credentialFields is not valid/);
    expect(
      reasonFor(valid({ credentialFields: [{ name: 'token', label: 'x' } as never] })),
    ).toMatch(/credentialFields is not valid/);
  });

  it('checks every entry: one refused kind never stops the others', () => {
    const good = valid({ kindId: 'good-kind' });
    const result = checkRegistry([valid({ contractVersion: 0 }), good]);
    expect(result.available).toEqual([good]);
    expect(result.refused).toHaveLength(1);
  });
});

describe('checkDocument', () => {
  const doc = {
    externalId: 'doc-1',
    kind: 'document',
    title: 'Generated title',
    sourceTimestamp: '2026-11-30T10:00:00Z',
    text: 'Generated text',
  };

  it('accepts a valid document', () => {
    expect(checkDocument(doc)).toMatchObject({ ok: true, doc: { externalId: 'doc-1' } });
  });

  it.each([
    ['missing externalId', { ...doc, externalId: undefined }],
    ['non-string text', { ...doc, text: 42 }],
    ['a bad date', { ...doc, sourceTimestamp: 'last Tuesday' }],
    ['an unknown kind', { ...doc, kind: 'email' }],
    ['text over 5,000,000 characters', { ...doc, text: 'a'.repeat(MAX_TEXT_CHARS + 1) }],
  ])('refuses a document with %s as contract-violation', (_, bad) => {
    expect(checkDocument(bad)).toMatchObject({ ok: false, code: 'contract-violation' });
  });
});

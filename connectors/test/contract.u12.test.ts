import { describe, expect, it } from 'vitest';
import { checkPushChanges, checkRegistry } from '../src/check.ts';
import { CONTRACT_VERSION, manifestSchema, type Connector } from '../src/contract.ts';

const webhook = (over: Record<string, unknown> = {}): Connector =>
  ({
    manifest: {
      kindId: 'generated-kind',
      displayName: 'Generated kind',
      contractVersion: CONTRACT_VERSION,
      scopeKinds: ['channel'],
      credentialFields: [],
      pushMode: 'webhook',
      ...over,
    },
    describeScopes: async () => [],
    testConnection: async () => ({ externalAccountId: 'a' }),
    listChanges: async () => ({ changes: [], nextCursor: null, hasMore: false }),
    fetchDocument: async () => {
      throw new Error('not used');
    },
    subscribe: async () => ({ subscriptionId: 's', expiresAt: null, secret: 'x' }),
    renew: async () => ({ expiresAt: null }),
    unsubscribe: async () => undefined,
    verifyPush: async () => ({ valid: true }),
  }) as Connector;
const change = (n: number) => ({ type: 'upsert', externalId: `doc-${n}`, scopeId: 'channel:C1' });

/** U12 BR5.7 (C4 change): a hand-set-up push, and the changes a push carries. */
describe('pushSetup in the manifest', () => {
  it('is optional, api or manual', () => {
    const base = webhook().manifest;
    expect(manifestSchema.safeParse(base).success).toBe(true);
    for (const pushSetup of ['api', 'manual'])
      expect(manifestSchema.safeParse({ ...base, pushSetup }).success).toBe(true);
    expect(manifestSchema.safeParse({ ...base, pushSetup: 'other' }).success).toBe(false);
  });

  it("U8's start-up check accepts api and manual and refuses anything else", () => {
    for (const pushSetup of [undefined, 'api', 'manual'])
      expect(checkRegistry([webhook(pushSetup ? { pushSetup } : {})]).refused).toEqual([]);
    expect(checkRegistry([webhook({ pushSetup: 'by-hand' })]).refused).toEqual([
      { kindId: 'generated-kind', reason: 'pushSetup by-hand is not valid: api or manual' },
    ]);
  });
});

describe('PushVerification.changes', () => {
  it('accepts no changes, and up to 100 C4 changes', () => {
    expect(checkPushChanges(undefined)).toEqual({ ok: true, changes: [] });
    expect(checkPushChanges([])).toEqual({ ok: true, changes: [] });
    const hundred = Array.from({ length: 100 }, (_, i) => change(i));
    expect(checkPushChanges(hundred)).toEqual({ ok: true, changes: hundred });
    expect(checkPushChanges([{ type: 'delete', externalId: 'doc-1' }])).toEqual({
      ok: true,
      changes: [{ type: 'delete', externalId: 'doc-1' }],
    });
  });

  it('refuses more than 100, or any change that is not a C4 change, counting them', () => {
    expect(checkPushChanges(Array.from({ length: 101 }, (_, i) => change(i)))).toEqual({
      ok: false,
      count: 101,
    });
    for (const bad of [
      [{ type: 'update', externalId: 'x', scopeId: 's' }],
      [{ type: 'upsert', externalId: '', scopeId: 's' }],
      [{ type: 'upsert', externalId: 'x' }],
      [{ type: 'upsert', externalId: 'x'.repeat(401), scopeId: 's' }],
      [{ type: 'upsert', externalId: 'x', scopeId: 's', extra: 1 }],
      'not a list',
    ])
      expect(checkPushChanges(bad)).toMatchObject({ ok: false });
  });
});

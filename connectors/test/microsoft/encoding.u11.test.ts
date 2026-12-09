import { describe, expect, it } from 'vitest';
import { ConnectorError } from '../../src/contract.ts';
import {
  MAX_CURSOR_CHARS,
  MAX_SUBSCRIPTION_CHARS,
  decodeCursor,
  decodeSubscription,
  encodeCursor,
  encodeSubscription,
  scopesDigest,
  type MicrosoftCursor,
} from '../../src/microsoft/cursor.ts';

const cursor = (o: Partial<MicrosoftCursor> = {}): MicrosoftCursor => ({
  version: 1,
  phase: 'incremental',
  scopesDigest: scopesDigest(['site:s-pol']),
  driveTokens: { abcdefgh: 'token-1' },
  fullListing: { feedIndex: 1, skipToken: '$skiptoken=0.200' },
  chatSince: '2026-12-08T09:00:00.000Z',
  chatPosition: 3,
  meetSince: '2026-12-08T08:00:00.000Z',
  meetPosition: 2,
  meetSeen: ['h1aaaaaa', 'h2aaaaaa'],
  ...o,
});
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const GUID = (n: number) => `0000000${n}-aaaa-4bbb-8ccc-00000000000${n}`;

/** MicrosoftCursor and MicrosoftSubscription (entities.md; NFR12.16, NFR5.25, BR3.4, BR5.5). */
describe('MicrosoftCursor', () => {
  it('round-trips through base64url JSON with version 1 and every field', () => {
    const value = cursor();
    const encoded = encodeCursor(value);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(encoded)).toEqual(value);
  });

  it('reads as null when it does not decode, has another version, breaks its shape or is over 4,000 characters', () => {
    expect(decodeCursor(null)).toBeNull();
    expect(decodeCursor('not base64 !')).toBeNull();
    expect(decodeCursor(Buffer.from('{not json').toString('base64url'))).toBeNull();
    expect(decodeCursor(b64({ ...cursor(), version: 2 }))).toBeNull();
    expect(decodeCursor(b64({ ...cursor(), phase: 'other' }))).toBeNull();
    expect(decodeCursor(b64({ ...cursor(), extra: 1 }))).toBeNull();
    expect(decodeCursor('A'.repeat(MAX_CURSOR_CHARS + 1))).toBeNull();
  });

  it('near the limit cuts meetSeen oldest first and stays within 4,000 characters', () => {
    const seen = Array.from({ length: 400 }, (_, n) => `h${String(n).padStart(7, '0')}`);
    const encoded = encodeCursor(cursor({ meetSeen: seen }));
    expect(encoded.length).toBeLessThanOrEqual(MAX_CURSOR_CHARS);
    const kept = decodeCursor(encoded)!.meetSeen!;
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(seen.length);
    expect(kept).toEqual(seen.slice(seen.length - kept.length));
  });

  it('throws not-supported when the delta tokens alone do not fit, never cutting a token (NFR4.13)', () => {
    const driveTokens = Object.fromEntries(
      Array.from({ length: 20 }, (_, n) => [`feed${String(n).padStart(4, '0')}`, 'x'.repeat(200)]),
    );
    const error = (() => {
      try {
        encodeCursor(cursor({ driveTokens, meetSeen: ['h1aaaaaa'] }));
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(ConnectorError);
    expect(error).toMatchObject({
      code: 'not-supported',
      message: "the chosen libraries' change positions do not fit; choose fewer libraries",
    });
  });

  it('scopesDigest is the same for the same scopes in any order, and differs for others', () => {
    expect(scopesDigest(['site:a', 'chat:b', 'person:c'])).toBe(
      scopesDigest(['person:c', 'site:a', 'chat:b']),
    );
    expect(scopesDigest(['site:a'])).not.toBe(scopesDigest(['site:b']));
  });
});

describe('MicrosoftSubscription', () => {
  it('round-trips the Graph subscription ids in order with the earliest expiry', () => {
    const value = {
      graphSubscriptionIds: [GUID(1), GUID(2), GUID(3)],
      expiresAt: '2026-12-31T10:00:00.000Z',
    };
    const encoded = encodeSubscription(value);
    expect(decodeSubscription(encoded)).toEqual(value);
  });

  it('ten feeds fit in 400 characters', () => {
    const ids = Array.from(
      { length: 10 },
      (_, n) => `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`,
    );
    const encoded = encodeSubscription({
      graphSubscriptionIds: ids,
      expiresAt: '2026-12-31T10:00:00.000Z',
    });
    expect(encoded.length).toBeLessThanOrEqual(MAX_SUBSCRIPTION_CHARS);
  });

  it('a bad or over-long subscription id reads as null', () => {
    expect(decodeSubscription('')).toBeNull();
    expect(decodeSubscription('garbage')).toBeNull();
    expect(decodeSubscription('v1.zz.!!!')).toBeNull();
    expect(decodeSubscription(`v1.1.${'A'.repeat(MAX_SUBSCRIPTION_CHARS)}`)).toBeNull();
  });
});

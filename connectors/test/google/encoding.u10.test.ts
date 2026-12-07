import { describe, expect, it } from 'vitest';
import {
  MAX_CURSOR_CHARS,
  decodeCursor,
  decodeSubscription,
  encodeCursor,
  encodeSubscription,
  fitsSubscriptionId,
  scopesDigest,
  type GoogleCursor,
  type GoogleSubscription,
} from '../../src/google/cursor.ts';

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

const cursor = (over: Partial<GoogleCursor> = {}): GoogleCursor => ({
  version: 1,
  phase: 'full',
  scopesDigest: scopesDigest(['folder:f-1']),
  feedTokens: { abcdefgh: '1234' },
  fullListing: { feedIndex: 1, pageToken: 'page-token-2' },
  meetSince: '2026-11-07T10:00:00.000Z',
  meetPosition: 3,
  meetSeen: ['h1h1h1h1', 'h2h2h2h2'],
  ...over,
});

/** GoogleCursor (BR3.1, BR3.4, NFR5.17, NFR12.10). */
describe('GoogleCursor encoding', () => {
  it('round-trips through base64url JSON with version 1', () => {
    const c = cursor();
    const encoded = encodeCursor(c);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(encoded)).toEqual(c);
    expect(
      decodeCursor(encodeCursor(cursor({ phase: 'incremental', fullListing: undefined }))),
    ).toEqual(cursor({ phase: 'incremental', fullListing: undefined }));
  });

  it.each([
    ['null', null],
    ['not base64 JSON', '!!!not-a-cursor'],
    ['another version', b64({ ...cursor(), version: 2 })],
    ['a missing field', b64({ version: 1, phase: 'full' })],
    ['over 4,000 characters', 'A'.repeat(MAX_CURSOR_CHARS + 1)],
  ])('reads %s as null', (_, value) => {
    expect(decodeCursor(value)).toBeNull();
  });

  it('fits a cursor near the limit by dropping meetSeen oldest first', () => {
    const seen = Array.from({ length: 400 }, (_, i) => `s${String(i).padStart(7, '0')}`);
    const encoded = encodeCursor(cursor({ meetSeen: seen }));
    expect(encoded.length).toBeLessThanOrEqual(MAX_CURSOR_CHARS);
    const kept = decodeCursor(encoded)!.meetSeen!;
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(seen.length);
    expect(kept).toEqual(seen.slice(seen.length - kept.length));
  });
});

describe('scopesDigest', () => {
  it('is the same for the same scopes in any order and differs when one changes', () => {
    const a = scopesDigest(['folder:f-1', 'drive:d-1', 'person:p@example-one.test']);
    expect(scopesDigest(['person:p@example-one.test', 'folder:f-1', 'drive:d-1'])).toBe(a);
    expect(scopesDigest(['folder:f-1', 'drive:d-2', 'person:p@example-one.test'])).not.toBe(a);
  });
});

/** GoogleSubscription (BR5.3, BR5.6, NFR5.17). */
describe('GoogleSubscription encoding', () => {
  const sub: GoogleSubscription = {
    version: 1,
    baseId: 'AbCdEfGhIj',
    channels: [
      { feed: 'abcdefgh', actAs: 0, resourceId: 'r'.repeat(27) },
      { feed: 'ijklmnop', actAs: 1, resourceId: 's'.repeat(27) },
    ],
    actAs: ['alice@example-one.test', 'bob@example-one.test'],
    expiresAt: '2026-12-14T10:00:00.000Z',
  };

  it('round-trips', () => {
    const encoded = encodeSubscription(sub);
    expect(fitsSubscriptionId(encoded)).toBe(true);
    expect(decodeSubscription(encoded)).toEqual(sub);
  });

  it('reads a bad one as null', () => {
    for (const bad of ['', 'not-base64!', b64({ version: 2 }), b64({ v: 1, b: 'x' })])
      expect(decodeSubscription(bad)).toBeNull();
  });

  it('does not fit past 400 characters', () => {
    expect(fitsSubscriptionId('a'.repeat(400))).toBe(true);
    expect(fitsSubscriptionId('a'.repeat(401))).toBe(false);
    const many = {
      ...sub,
      channels: Array.from({ length: 12 }, (_, i) => ({
        feed: 'abcdefgh',
        actAs: i,
        resourceId: 'r'.repeat(27),
      })),
      actAs: Array.from({ length: 12 }, (_, i) => `person-${i}@example-one.test`),
    };
    expect(fitsSubscriptionId(encodeSubscription(many))).toBe(false);
  });
});

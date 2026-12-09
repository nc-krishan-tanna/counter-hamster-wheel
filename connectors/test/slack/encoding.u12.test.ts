import { describe, expect, it } from 'vitest';
import {
  MAX_CURSOR_CHARS,
  checkPageCursor,
  decodeCursor,
  encodeCursor,
  scopesDigest,
  type SlackCursor,
} from '../../src/slack/cursor.ts';
import { isChannelId, isTs, parseThreadId, threadId } from '../../src/slack/schemas.ts';

const cursor: SlackCursor = {
  v: 1,
  scopesDigest: scopesDigest(['channel:C0GENERAL1']),
  phase: 'incremental',
  since: '2026-12-09T09:58:00.000Z',
  passStartedAt: '2026-12-09T10:00:00.000Z',
  position: { index: 2, pageCursor: 'bmV4dDo5OTk=' },
};
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** SlackCursor and ids (entities.md; BR3.1, NFR5.31, NFR5.32, NFR12.21, R-03). */
describe('SlackCursor', () => {
  it('round-trips through base64url JSON with v 1', () => {
    const encoded = encodeCursor(cursor);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(JSON.parse(Buffer.from(encoded, 'base64url').toString())).toMatchObject({ v: 1 });
    expect(decodeCursor(encoded)).toEqual(cursor);
    const between: SlackCursor = {
      v: 1,
      scopesDigest: 'abc',
      phase: 'full',
      passStartedAt: cursor.passStartedAt,
    };
    expect(decodeCursor(encodeCursor(between))).toEqual(between);
  });

  it('reads as null when it does not decode, has another version, has extra fields or is over 4,000 characters', () => {
    expect(decodeCursor(null)).toBeNull();
    expect(decodeCursor('')).toBeNull();
    expect(decodeCursor('not base64 !')).toBeNull();
    expect(decodeCursor(Buffer.from('{not json').toString('base64url'))).toBeNull();
    expect(decodeCursor(b64({ ...cursor, v: 2 }))).toBeNull();
    expect(decodeCursor(b64({ ...cursor, extra: 1 }))).toBeNull();
    expect(decodeCursor(b64({ ...cursor, phase: 'other' }))).toBeNull();
    expect(decodeCursor(b64({ ...cursor, position: { index: -1 } }))).toBeNull();
    const long = b64({ ...cursor, scopesDigest: 'a'.repeat(MAX_CURSOR_CHARS) });
    expect(long.length).toBeGreaterThan(MAX_CURSOR_CHARS);
    expect(decodeCursor(long)).toBeNull();
  });

  it('refuses a Slack paging cursor over 500 characters as unavailable', () => {
    expect(checkPageCursor('a'.repeat(500))).toBe('a'.repeat(500));
    expect(() => checkPageCursor('a'.repeat(501))).toThrow(
      expect.objectContaining({ code: 'unavailable' }),
    );
  });

  it('gives the same digest for the same scopes in any order, and another for other scopes', () => {
    const a = scopesDigest(['channel:C0A1', 'channel:C0B2']);
    expect(scopesDigest(['channel:C0B2', 'channel:C0A1'])).toBe(a);
    expect(scopesDigest(['channel:C0A1'])).not.toBe(a);
  });
});

describe('ids', () => {
  it('accepts C and G channel ids, never D', () => {
    for (const id of ['C0GENERAL1', 'G0PRIVATE1', 'C01']) expect(isChannelId(id)).toBe(true);
    for (const id of ['D0DIRECT01', 'c0lower', 'C0', 'C0-BAD', `C${'A'.repeat(31)}`, ''])
      expect(isChannelId(id)).toBe(false);
  });

  it('accepts a ts of 10 digits, a dot and 6 digits only', () => {
    expect(isTs('1765274400.000100')).toBe(true);
    for (const ts of ['1765274400', '1765274400.1', '176527440.000100', 'x765274400.000100'])
      expect(isTs(ts)).toBe(false);
  });

  it('parses thread:<channel>:<ts> and nothing else', () => {
    expect(threadId('C0GENERAL1', '1765274400.000100')).toBe('thread:C0GENERAL1:1765274400.000100');
    expect(parseThreadId('thread:C0GENERAL1:1765274400.000100')).toEqual({
      channel: 'C0GENERAL1',
      ts: '1765274400.000100',
    });
    for (const bad of [
      'thread:D0DIRECT01:1765274400.000100',
      'thread:C0GENERAL1:1765274400',
      'thread:C0GENERAL1:1765274400.000100:x',
      'file:C0GENERAL1:1765274400.000100',
      'thread:C0GENERAL1',
      '',
    ])
      expect(parseThreadId(bad)).toBeNull();
  });
});

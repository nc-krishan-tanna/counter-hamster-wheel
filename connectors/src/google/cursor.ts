/**
 * GoogleCursor and GoogleSubscription (entities.md; NFR12.10, NFR5.17): compact JSON with a version,
 * base64url-encoded, checked by zod on read. Anything that does not decode reads as null: a bad
 * cursor restarts a full listing (BR3.1), and a bad subscription id stops nothing (BR5.3).
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';

/** C4: a cursor is at most 4,000 characters (BR3.4). */
export const MAX_CURSOR_CHARS = 4_000;
/** U8 providerSubscriptionId: at most 400 characters (BR5.6). */
export const MAX_SUBSCRIPTION_CHARS = 400;

/** An 8-character hash, for feed keys and transcript ids inside the cursor. */
export const shortHash = (value: string) =>
  createHash('sha256').update(value).digest('base64url').slice(0, 8);

/** The same for the same scopes in any order (BR3.1). */
export const scopesDigest = (scopeIds: readonly string[]) =>
  createHash('sha256')
    .update([...scopeIds].sort().join('\n'))
    .digest('base64url')
    .slice(0, 12);

const cursorSchema = z
  .object({
    version: z.literal(1),
    phase: z.enum(['full', 'incremental']),
    scopesDigest: z.string().max(40),
    feedTokens: z.record(z.string().max(16), z.string().max(200)),
    fullListing: z
      .object({
        feedIndex: z.number().int().min(0),
        pageToken: z.string().max(1_000).optional(),
      })
      .strict()
      .optional(),
    /** Feeds that joined after the full listing; only they are listed in full (absent: all feeds). */
    fullFeeds: z.array(z.string().max(16)).max(40).optional(),
    /** A page left part way at the time limit: re-read with the same size, skip what was handled. */
    pageResume: z
      .object({
        feed: z.string().max(16),
        size: z.number().int().min(1).max(1_000),
        done: z.number().int().min(1),
        last: z.string().max(200),
      })
      .strict()
      .optional(),
    meetSince: z.string().max(40).optional(),
    meetPosition: z.number().int().min(0).optional(),
    meetSeen: z.array(z.string().max(16)).optional(),
  })
  .strict();
export type GoogleCursor = z.infer<typeof cursorSchema>;

const toBase64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
function fromBase64(encoded: string | null, max: number): unknown {
  if (!encoded || encoded.length > max || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  try {
    return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export function decodeCursor(encoded: string | null): GoogleCursor | null {
  const parsed = cursorSchema.safeParse(fromBase64(encoded, MAX_CURSOR_CHARS));
  return parsed.success ? parsed.data : null;
}

/** Encodes within 4,000 characters, cutting meetSeen oldest first (BR3.4). */
export function encodeCursor(cursor: GoogleCursor): string {
  let seen = cursor.meetSeen ?? [];
  for (;;) {
    const encoded = toBase64({ ...cursor, ...(cursor.meetSeen ? { meetSeen: seen } : {}) });
    const over = encoded.length - MAX_CURSOR_CHARS;
    if (over <= 0) return encoded;
    // shortcut: a cursor too big without meetSeen cannot happen within 40 feeds; fail loudly if it does.
    if (seen.length === 0) throw new Error('the Google cursor does not fit in 4,000 characters');
    // Each hash costs about 11 JSON characters, about 15 once encoded.
    seen = seen.slice(Math.max(1, Math.ceil(over / 14)));
  }
}

/** Short keys keep the id within 400 characters: { v, b, c: [[feed, actAs, resourceId]], a, e }. */
const subscriptionSchema = z
  .object({
    v: z.literal(1),
    b: z.string().min(1).max(20),
    c: z.array(z.tuple([z.string().max(16), z.number().int().min(0), z.string().min(1).max(200)])),
    a: z.array(z.string().min(3).max(254)),
    e: z.string().max(40),
  })
  .strict();

export interface GoogleSubscription {
  version: 1;
  baseId: string;
  channels: { feed: string; actAs: number; resourceId: string }[];
  actAs: string[];
  expiresAt: string;
}

export const encodeSubscription = (s: GoogleSubscription) =>
  toBase64({
    v: s.version,
    b: s.baseId,
    c: s.channels.map((c) => [c.feed, c.actAs, c.resourceId]),
    a: s.actAs,
    e: s.expiresAt,
  });

export function decodeSubscription(encoded: string): GoogleSubscription | null {
  const parsed = subscriptionSchema.safeParse(fromBase64(encoded, MAX_SUBSCRIPTION_CHARS));
  if (!parsed.success) return null;
  const { b, c, a, e } = parsed.data;
  if (c.some(([, actAs]) => actAs >= a.length)) return null;
  return {
    version: 1,
    baseId: b,
    channels: c.map(([feed, actAs, resourceId]) => ({ feed, actAs, resourceId })),
    actAs: a,
    expiresAt: e,
  };
}

export const fitsSubscriptionId = (encoded: string) => encoded.length <= MAX_SUBSCRIPTION_CHARS;

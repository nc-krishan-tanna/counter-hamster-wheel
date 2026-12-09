/**
 * MicrosoftCursor and MicrosoftSubscription (entities.md; NFR12.16, NFR5.25): compact JSON with a
 * version, base64url-encoded, checked by zod on read. Anything that does not decode reads as null:
 * a bad cursor restarts a full listing (BR3.1), a bad subscription id deletes nothing (BR5.3).
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Change } from '../contract.ts';
import { MESSAGES, notSupported } from './errors.ts';

/** C4: a cursor is at most 4,000 characters (BR3.4). */
export const MAX_CURSOR_CHARS = 4_000;
/** U8 providerSubscriptionId: at most 400 characters (BR5.5). */
export const MAX_SUBSCRIPTION_CHARS = 400;

/** An 8-character hash, for drive keys and transcript ids inside the cursor. */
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
    /** Drive key (8-character hash of the drive id) to the delta link's `token`. */
    driveTokens: z.record(z.string().max(16), z.string().max(2_000)),
    /** The feed being read and Graph's place inside it (`$skiptoken=...` or `token=...`). */
    fullListing: z
      .object({
        feedIndex: z.number().int().min(0),
        skipToken: z.string().max(2_000).optional(),
      })
      .strict()
      .optional(),
    chatSince: z.string().max(40).optional(),
    chatPosition: z.number().int().min(0).optional(),
    /** Inside the conversation at chatPosition: Graph's page and how many of it are done. */
    chatPage: z
      .object({
        position: z.string().max(2_000).optional(),
        offset: z.number().int().min(0).max(1_000),
      })
      .strict()
      .optional(),
    meetSince: z.string().max(40).optional(),
    meetPosition: z.number().int().min(0).optional(),
    meetSeen: z.array(z.string().max(16)).optional(),
  })
  .strict();
export type MicrosoftCursor = z.infer<typeof cursorSchema>;

const toBase64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

export function decodeCursor(encoded: string | null): MicrosoftCursor | null {
  if (!encoded || encoded.length > MAX_CURSOR_CHARS || !/^[A-Za-z0-9_-]+$/.test(encoded))
    return null;
  try {
    const parsed = cursorSchema.safeParse(
      JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Encodes within 4,000 characters, cutting meetSeen oldest first (BR3.4); when the rest alone
 * does not fit, refuses rather than cutting a delta token (NFR4.13).
 */
export function encodeCursor(cursor: MicrosoftCursor): string {
  let seen = cursor.meetSeen ?? [];
  for (;;) {
    const encoded = toBase64({ ...cursor, ...(cursor.meetSeen ? { meetSeen: seen } : {}) });
    const over = encoded.length - MAX_CURSOR_CHARS;
    if (over <= 0) return encoded;
    if (seen.length === 0) throw notSupported(MESSAGES.positionsTooLong);
    // Each hash costs about 11 JSON characters, about 15 once encoded.
    seen = seen.slice(Math.max(1, Math.ceil(over / 14)));
  }
}

/** One listChanges call's page and clock, shared by the drive, chat and transcript passes. */
export interface Budget {
  started: number;
  report(change: Change): void;
  /** pageSize changes are collected. */
  full(): boolean;
  /** 45 seconds have passed (after at least one page, so every call makes progress). */
  late(): boolean;
  read(): void;
  room(): number;
}

export interface MicrosoftSubscription {
  graphSubscriptionIds: string[];
  expiresAt: string;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const guidToBase64 = (id: string) => Buffer.from(id.replace(/-/g, ''), 'hex').toString('base64url');
function base64ToGuid(value: string): string | null {
  if (!/^[A-Za-z0-9_-]{22}$/.test(value)) return null;
  const hex = Buffer.from(value, 'base64url').toString('hex');
  if (hex.length !== 32) return null;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** True when every Graph subscription id is a GUID, so the compact form can carry it. */
export const isGuid = (id: string) => GUID.test(id.toLowerCase());

/**
 * `v1.<expiry seconds, base36>.<id>.<id>...`, each GUID as 22 base64url characters, so ten drive
 * feeds fit well inside 400 characters (BR5.5).
 */
export const encodeSubscription = (s: MicrosoftSubscription) =>
  [
    'v1',
    Math.floor(Date.parse(s.expiresAt) / 1000).toString(36),
    ...s.graphSubscriptionIds.map((id) => guidToBase64(id.toLowerCase())),
  ].join('.');

export function decodeSubscription(encoded: string): MicrosoftSubscription | null {
  if (!encoded || encoded.length > MAX_SUBSCRIPTION_CHARS) return null;
  const [version, expiry, ...ids] = encoded.split('.');
  if (version !== 'v1' || !expiry || !/^[0-9a-z]{1,12}$/.test(expiry) || ids.length === 0)
    return null;
  const guids = ids.map(base64ToGuid);
  if (guids.some((g) => g === null)) return null;
  return {
    graphSubscriptionIds: guids as string[],
    expiresAt: new Date(parseInt(expiry, 36) * 1000).toISOString(),
  };
}

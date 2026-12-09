/**
 * SlackCursor and ChannelPosition (entities.md; BR3.1, BR3.4, NFR5.32, NFR12.21): compact JSON
 * with a version, base64url-encoded, checked by zod on read. Anything that does not decode reads
 * as null, which restarts a full listing.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ConnectorError } from '../contract.ts';
import { MESSAGES } from './errors.ts';

/** C4: a cursor is at most 4,000 characters. */
export const MAX_CURSOR_CHARS = 4_000;
/** NFR12.21: Slack's paging cursor kept in the position is at most 500 characters. */
export const MAX_PAGE_CURSOR_CHARS = 500;

const iso = z
  .string()
  .max(40)
  .refine((v) => !Number.isNaN(Date.parse(v)));

const cursorSchema = z
  .object({
    v: z.literal(1),
    scopesDigest: z.string().max(40),
    phase: z.enum(['full', 'incremental']),
    since: iso.optional(),
    passStartedAt: iso,
    position: z
      .object({
        index: z.number().int().min(0).max(1_000),
        pageCursor: z.string().min(1).max(MAX_PAGE_CURSOR_CHARS).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type SlackCursor = z.infer<typeof cursorSchema>;
export type ChannelPosition = NonNullable<SlackCursor['position']>;

/** The same for the same scopes in any order (BR3.1). */
export const scopesDigest = (scopeIds: readonly string[]) =>
  createHash('sha256')
    .update([...scopeIds].sort().join('\n'))
    .digest('base64url')
    .slice(0, 12);

export function decodeCursor(encoded: string | null): SlackCursor | null {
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

/** Always far under 4,000 characters: the cursor holds where a pass stopped, never messages. */
export const encodeCursor = (cursor: SlackCursor) =>
  Buffer.from(JSON.stringify(cursor)).toString('base64url');

/** A Slack paging cursor that may go into the position (NFR12.21). */
export function checkPageCursor(pageCursor: string): string {
  if (pageCursor.length > MAX_PAGE_CURSOR_CHARS)
    throw new ConnectorError('unavailable', MESSAGES.pageCursorTooLong);
  return pageCursor;
}

/**
 * Keyset cursors for newest-first pages (C1 pagination): the last row's timestamp, as Postgres
 * text so no precision is lost, and its uuid. A malformed cursor reads as the first page.
 */
export function encodeKeyset(at: string, id: string): string {
  return Buffer.from(JSON.stringify([at, id])).toString('base64url');
}

export function decodeKeyset(cursor: string | undefined): { at: string; id: string } | undefined {
  if (!cursor) return undefined;
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      Array.isArray(value) &&
      typeof value[0] === 'string' &&
      typeof value[1] === 'string' &&
      !Number.isNaN(Date.parse(value[0])) &&
      /^[0-9a-f-]{36}$/i.test(value[1])
    )
      return { at: value[0], id: value[1] };
  } catch {
    // fall through
  }
  return undefined;
}

/** A row without the `at` text column that only the cursor needs. */
export function dropAt<T extends { at: string }>(row: T): Omit<T, 'at'> {
  const copy: Partial<T> = { ...row };
  delete copy.at;
  return copy as Omit<T, 'at'>;
}

/** Splits `limit + 1` fetched rows into a page and the next cursor (null on the last page). */
export function pageOf<T>(rows: T[], limit: number, cursorOf: (last: T) => string) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last ? cursorOf(last) : null };
}

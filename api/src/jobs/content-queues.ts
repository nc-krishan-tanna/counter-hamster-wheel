/**
 * C3 content queues (U8 publishes, U9 consumes): everyday content on `content.changed`, a
 * connection's first sync on `content.backfill`, newest first by pg-boss priority (U9 PD1, SD5).
 */
export const CONTENT_CHANGED = 'content.changed';
export const CONTENT_BACKFILL = 'content.backfill';

const PRIORITY_EPOCH = Date.UTC(2020, 0, 1);

/** U9 SD5: whole days from 2020-01-01 to `changedAt` (never below 0), so newer runs first. */
export const backfillPriority = (changedAt: Date) =>
  Math.max(0, Math.floor((changedAt.getTime() - PRIORITY_EPOCH) / 86_400_000));

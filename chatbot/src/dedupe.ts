import { LRUCache } from 'lru-cache';

/** BR1.3: an event id seen in the last 10 minutes is dropped (per copy, in memory). */
export function createDedupe(o: { now?: () => number; ttlMs?: number } = {}) {
  const now = o.now ?? Date.now;
  const cache = new LRUCache<string, true>({
    max: 50_000,
    ttl: o.ttlMs ?? 10 * 60_000,
    perf: { now },
    ttlResolution: 0,
  });
  return {
    /** True when `key` was already seen; records it otherwise. */
    seen(key: string): boolean {
      if (cache.has(key)) return true;
      cache.set(key, true);
      return false;
    },
  };
}

export type Dedupe = ReturnType<typeof createDedupe>;

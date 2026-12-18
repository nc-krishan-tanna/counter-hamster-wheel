/**
 * The key cache (SD4, BR5.2, SC1): an LRU of at most 1,000 organisations for 5 minutes, only for
 * addresses an event has arrived on, and a separate LRU of 10,000 unknown addresses for 1 minute.
 * Uncached lookups are capped at 600 a minute per copy; beyond that an uncached address is
 * treated as unknown (the caller answers 401) without reaching the api. Keys are never logged.
 */
import { LRUCache } from 'lru-cache';
import type { OrganisationKeys, Platform } from './types.ts';

export type Lookup = (address: string, platform: Platform) => Promise<OrganisationKeys | null>;

export type LookupResult = 'hit' | 'miss' | 'not-found' | 'negative-hit' | 'limited';

export function createKeyStore(o: {
  lookup: Lookup;
  now?: () => number;
  maxLookupsPerMinute?: number;
  onResult?: (result: LookupResult) => void;
}) {
  const now = o.now ?? Date.now;
  const perf = { now };
  const cap = o.maxLookupsPerMinute ?? 600;
  const keys = new LRUCache<string, OrganisationKeys>({
    max: 1_000,
    ttl: 5 * 60_000,
    perf,
    ttlResolution: 0,
  });
  const unknown = new LRUCache<string, true>({ max: 10_000, ttl: 60_000, perf, ttlResolution: 0 });
  const report = o.onResult ?? (() => undefined);
  let windowStart = now();
  let used = 0;

  return {
    /** Null: unknown address, no links, or over the lookup cap. Throws when the api is down. */
    async get(address: string, platform: Platform): Promise<OrganisationKeys | null> {
      const key = `${platform}:${address}`;
      const cached = keys.get(key);
      if (cached) return (report('hit'), cached);
      if (unknown.has(key)) return (report('negative-hit'), null);
      if (now() - windowStart >= 60_000) {
        windowStart = now();
        used = 0;
      }
      if (used >= cap) return (report('limited'), null);
      used += 1;
      const found = await o.lookup(address, platform);
      if (!found) {
        unknown.set(key, true);
        report('not-found');
        return null;
      }
      keys.set(key, found);
      report('miss');
      return found;
    },
    negativeSize: () => unknown.size,
  };
}

export type KeyStore = ReturnType<typeof createKeyStore>;

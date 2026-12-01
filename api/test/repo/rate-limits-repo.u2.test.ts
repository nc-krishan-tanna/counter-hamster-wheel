import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hitLimit, peekLimit } from '../../src/access/rate-limits.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

describe('rate-limit counters', () => {
  let f: U2Fixture;
  beforeAll(async () => {
    f = await u2Fixture();
  });
  afterAll(() => f.close());

  const rule = { name: 'test', windowSeconds: 900, max: 5 };

  it('counts correctly under 20 concurrent calls (one atomic upsert each)', async () => {
    const now = new Date('2026-11-30T10:00:00Z');
    const results = await Promise.all(
      Array.from({ length: 20 }, () => hitLimit(f.db, rule, 'someone@x.example', now)),
    );
    expect(results.map((r) => r.count).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
  });

  it('answers when the window ends, and starts a new window after it', async () => {
    const now = new Date('2026-11-30T11:05:00Z');
    for (let i = 0; i < 5; i += 1) await hitLimit(f.db, rule, 'k2', now);
    const sixth = await hitLimit(f.db, rule, 'k2', now);
    expect(sixth).toMatchObject({ allowed: false, retryAfterSeconds: 600 });
    const later = new Date('2026-11-30T11:15:00Z');
    expect(await hitLimit(f.db, rule, 'k2', later)).toMatchObject({ count: 1, allowed: true });
  });

  it('peeks without counting', async () => {
    const now = new Date('2026-11-30T12:00:00Z');
    await hitLimit(f.db, rule, 'k3', now);
    expect(await peekLimit(f.db, rule, 'k3', now)).toMatchObject({ count: 1, allowed: true });
    expect(await peekLimit(f.db, rule, 'k3', now)).toMatchObject({ count: 1 });
    expect(await peekLimit(f.db, rule, 'never', now)).toMatchObject({ count: 0, allowed: true });
  });

  it('stores only a hash of the value, never the value itself', async () => {
    const { rows } = await f.su('SELECT key FROM rate_limit_counters');
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.key).toMatch(/^[0-9a-f]{64}$/);
  });
});

import { describe, expect, it } from 'vitest';
import { BUDGETS, REQUEST_DEADLINE_MS, startDeadline } from '../../src/query/deadline.ts';

/** U14 plan Step 12 (performance design, One deadline per request; NFR2.6). */
describe('request deadline', () => {
  const clock = (start = 0) => {
    const c = { ms: start, now: () => c.ms };
    return c;
  };

  it('is 28 seconds, 2 inside the 30-second caller time-out, with the per-call budgets', () => {
    expect(REQUEST_DEADLINE_MS).toBe(28_000);
    expect(BUDGETS).toEqual({
      searchTerms: 1_500,
      answer: 25_000,
      classify: 4_000,
      draft: 10_000,
      summarise: 15_000,
    });
  });

  it("a call's budget is the smaller of its own and the time left", () => {
    const c = clock();
    const d = startDeadline(28_000, c.now);
    expect(d.budget(1_500)).toBe(1_500);
    c.ms = 10_000;
    expect(d.budget(25_000)).toBe(18_000);
    expect(d.left()).toBe(18_000);
  });

  it('under one second left starts no call (budget 0)', () => {
    const c = clock();
    const d = startDeadline(28_000, c.now);
    c.ms = 27_001;
    expect(d.budget(4_000)).toBe(0);
    c.ms = 27_000;
    expect(d.budget(4_000)).toBe(1_000);
    c.ms = 30_000;
    expect(d.budget(4_000)).toBe(0);
    expect(d.left()).toBe(0);
  });

  it('gives whole milliseconds, as timers need', () => {
    const c = clock();
    const d = startDeadline(28_000, c.now);
    c.ms = 10_000.75;
    expect(d.budget(25_000)).toBe(17_999);
  });
});

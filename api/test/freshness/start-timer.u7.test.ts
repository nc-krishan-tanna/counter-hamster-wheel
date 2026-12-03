import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ServiceDeps } from '../../src/deps.ts';
import { startFreshnessTimer } from '../../src/freshness/index.ts';
import { u7Fixture, type U7Fixture } from '../notifications/setup.ts';

/** W1 step 1 (NFR10.4; scalability design): the 10-minute timer that starts each day's runs. */
describe('freshness start timer', () => {
  let f: U7Fixture;
  let services: ServiceDeps;
  const timers: { stop(): void }[] = [];
  const today = new Date().toISOString().slice(0, 10);
  const at = (hhmm: string) => () => new Date(`${today}T${hhmm}:00Z`);

  beforeAll(async () => {
    f = await u7Fixture();
    services = {
      db: f.db,
      sys: f.sys,
      queue: f.queue,
      notify: f.notify,
      install: { installMode: 'self-hosted' },
      now: () => new Date(),
    } as unknown as ServiceDeps;
  });
  afterAll(async () => {
    for (const t of timers) t.stop();
    await f.close();
  });
  beforeEach(() => f.reset());

  /** A timer that never fires by itself; the test calls `tick`. */
  const timer = (now: () => Date) => {
    const t = startFreshnessTimer({ services, now, intervalMs: 3_600_000, runAtStart: false });
    timers.push(t);
    return t;
  };

  it('enqueues nothing before 06:00 UTC', async () => {
    expect(await timer(at('05:59')).tick()).toEqual([]);
    expect(await f.jobs('freshness.daily-check')).toEqual([]);
  });

  it('after 06:00 enqueues one job per active organisation with key freshness:<runDate> and payload { runDate }', async () => {
    const ids = await timer(at('06:01')).tick();
    expect(ids).toHaveLength(2);
    const jobs = await f.jobs('freshness.daily-check');
    expect(jobs.map((j) => j.organisationId).sort()).toEqual(
      [f.orgId('acme'), f.orgId('globex')].sort(),
    );
    for (const j of jobs) {
      expect(j.key).toBe(`freshness:${today}`);
      expect(j.payload).toEqual({ runDate: today });
    }
  });

  it('a second tick, and a second timer at the same moment, return the existing jobs', async () => {
    const first = await timer(at('07:00')).tick();
    const [again, other] = await Promise.all([
      timer(at('07:10')).tick(),
      timer(at('07:10')).tick(),
    ]);
    expect(again.sort()).toEqual(first.sort());
    expect(other.sort()).toEqual(first.sort());
    expect(await f.jobs('freshness.daily-check')).toHaveLength(2);
  });

  it('skips an organisation with a run row for today, and a suspended one', async () => {
    await f.su(
      `INSERT INTO freshness_runs (organisation_id, run_date, attempt, finished_at, complete) VALUES ($1, $2, 'first', now(), false)`,
      [f.orgId('globex'), today],
    );
    await f.su(`UPDATE organisations SET status = 'suspended' WHERE organisation_id = $1`, [
      f.orgId('acme'),
    ]);
    try {
      expect(await timer(at('08:00')).tick()).toEqual([]);
      expect(await f.jobs('freshness.daily-check')).toEqual([]);
    } finally {
      await f.su(`UPDATE organisations SET status = 'active' WHERE organisation_id = $1`, [
        f.orgId('acme'),
      ]);
    }
  });

  it('ticks every interval once started, and stopping it stops the ticks', async () => {
    let ticks = 0;
    const t = startFreshnessTimer({
      services,
      now: () => {
        ticks += 1;
        return new Date(`${today}T05:00:00Z`);
      },
      intervalMs: 10,
    });
    timers.push(t);
    await new Promise((r) => setTimeout(r, 80));
    t.stop();
    const seen = ticks;
    expect(seen).toBeGreaterThan(1);
    await new Promise((r) => setTimeout(r, 60));
    expect(ticks).toBe(seen);
  });
});

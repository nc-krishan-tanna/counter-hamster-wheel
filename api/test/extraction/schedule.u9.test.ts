import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startIngestionScheduler } from '../../src/ingestion/index.ts';
import { u8Api, type U8Api } from '../ingestion/harness.ts';

const MINUTE = 60_000;

/** U9 plan Step 15 (reliability design, Hourly backlog check): api's timer queues the check hourly. */
describe('extraction backlog check schedule', () => {
  let f: U8Api;
  let scheduler: ReturnType<typeof startIngestionScheduler>;

  beforeAll(async () => {
    f = await u8Api({ garage: false });
    scheduler = startIngestionScheduler(f.ingestion, { runAtStart: false });
  });
  afterAll(async () => {
    scheduler.stop();
    await f.close();
  });
  beforeEach(async () => {
    await f.resetIngestion();
    f.clock.now = new Date('2026-12-01T10:00:00Z');
  });

  it('queues extraction.backlog-check once per organisation per hour', async () => {
    await scheduler.tick();
    f.clock.now = new Date(f.clock.now.getTime() + MINUTE);
    await scheduler.tick();
    const first = await f.jobs('extraction.backlog-check');
    expect(first.map((j) => j.organisationId).sort()).toEqual(
      [f.s.acme.organisationId, f.s.globex.organisationId].sort(),
    );
    expect(first.every((j) => j.key === 'extraction.backlog-check:2026-12-01T10')).toBe(true);
    f.clock.now = new Date(f.clock.now.getTime() + 60 * MINUTE);
    await scheduler.tick();
    expect(await f.jobs('extraction.backlog-check')).toHaveLength(4);
  });
});

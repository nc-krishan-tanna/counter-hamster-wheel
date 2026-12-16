import { describe, expect, it } from 'vitest';
import { createAlerts } from '../../src/alerts.ts';
import { createExtractionMetrics } from '../../src/extraction/index.ts';
import { createApiMetrics } from '../../src/metrics.ts';

const MINUTE = 60_000;
const P2 = /^[a-z_]+ P[12] firing/;

/** U9 plan Step 19 (monitoring-design.md): the five extraction alert lines. */
describe('U9 extraction alert lines', () => {
  function setup() {
    const metrics = createApiMetrics();
    const x = createExtractionMetrics(metrics.registry);
    const clock = { now: Date.parse('2026-12-15T10:00:00Z') };
    const alerts = createAlerts(metrics, { now: () => clock.now });
    const at = async (minutes: number) => {
      clock.now = Date.parse('2026-12-15T10:00:00Z') + minutes * MINUTE;
      await alerts.sample();
    };
    const line = async (name: string) =>
      (await alerts.report()).split('\n').find((l) => l.startsWith(`${name} `)) ?? '';
    return { x, at, line };
  }

  it('reports every line ok when nothing happened', async () => {
    const s = setup();
    await s.at(0);
    expect(await s.line('extraction_slow')).toBe('extraction_slow P2 ok 0');
    expect(await s.line('extraction_in_unit_slow')).toBe('extraction_in_unit_slow P2 ok 0');
    expect(await s.line('extraction_deferring')).toBe('extraction_deferring P2 ok 0');
    expect(await s.line('extraction_failing')).toBe('extraction_failing P2 ok 0');
    expect(await s.line('extraction_stuck')).toBe('extraction_stuck P3 ok 0');
  });

  it('fires extraction_slow on a p95 over 300 s with at least 20 observations', async () => {
    const s = setup();
    await s.at(0);
    for (let i = 0; i < 19; i++) s.x.sloEndToEnd.observe(500);
    await s.at(1);
    expect(await s.line('extraction_slow')).toMatch(/ ok /);
    s.x.sloEndToEnd.observe(500);
    await s.at(2);
    const fired = await s.line('extraction_slow');
    expect(fired).toBe('extraction_slow P2 firing 600');
    expect(fired).toMatch(P2);
  });

  it('fires extraction_in_unit_slow on a p95 over 90 s with at least 20 observations', async () => {
    const s = setup();
    await s.at(0);
    for (let i = 0; i < 20; i++) s.x.sloInUnit.observe(100);
    await s.at(1);
    expect(await s.line('extraction_in_unit_slow')).toBe('extraction_in_unit_slow P2 firing 120');
    expect(await s.line('extraction_in_unit_slow')).toMatch(P2);
  });

  it('fires extraction_deferring above 5% of runs started, with at least 20 started', async () => {
    const s = setup();
    await s.at(0);
    s.x.started.inc({ queue: 'everyday' }, 40);
    s.x.deferred.inc({ reason: 'unavailable' }, 2);
    await s.at(1);
    expect(await s.line('extraction_deferring')).toBe('extraction_deferring P2 ok 0.05');
    s.x.deferred.inc({ reason: 'busy' });
    await s.at(2);
    expect(await s.line('extraction_deferring')).toBe('extraction_deferring P2 firing 0.075');
    expect(await s.line('extraction_deferring')).toMatch(P2);
  });

  it('fires extraction_failing on more than 5 failed runs in 15 minutes, counting only failed', async () => {
    const s = setup();
    await s.at(0);
    s.x.runs.inc({ end: 'done' }, 50);
    s.x.runs.inc({ end: 'failed' }, 5);
    await s.at(1);
    expect(await s.line('extraction_failing')).toBe('extraction_failing P2 ok 5');
    s.x.runs.inc({ end: 'failed' });
    await s.at(2);
    expect(await s.line('extraction_failing')).toBe('extraction_failing P2 firing 6');
  });

  it('fires extraction_stuck on any recovery, clearing 15 minutes later', async () => {
    const s = setup();
    await s.at(0);
    s.x.stuckRecovered.inc();
    await s.at(1);
    expect(await s.line('extraction_stuck')).toBe('extraction_stuck P3 firing 1');
    for (let m = 2; m <= 17; m++) await s.at(m);
    expect(await s.line('extraction_stuck')).toBe('extraction_stuck P3 ok 0');
  });
});

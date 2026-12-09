import { Counter } from 'prom-client';
import { describe, expect, it } from 'vitest';
import { createAlerts } from '../src/alerts.ts';
import { createApiMetrics, INGESTION_ALERT_METRICS } from '../src/metrics.ts';

const MINUTE = 60_000;

/**
 * U12 NFR13.12 (R-01): `ingestion_push_changes_lost P3` fires when push changes were dropped past
 * the 1,000 cap, or a known kind's push was rate-limited, in the last 5 minutes.
 */
describe('U12 push-loss alert line', () => {
  function setup() {
    const metrics = createApiMetrics();
    const clock = { now: Date.parse('2026-12-09T10:00:00Z') };
    const alerts = createAlerts(metrics, { now: () => clock.now });
    const dropped = new Counter({
      name: 'ingestion_push_changes_dropped_total',
      help: 'test',
      labelNames: ['kind'] as const,
      registers: [metrics.registry],
    });
    const rejected = new Counter({
      name: 'ingestion_push_rejected_total',
      help: 'test',
      labelNames: ['kind', 'reason'] as const,
      registers: [metrics.registry],
    });
    const line = async () =>
      (await alerts.report())
        .split('\n')
        .find((l) => l.startsWith('ingestion_push_changes_lost ')) ?? '';
    const at = async (minutes: number) => {
      clock.now = Date.parse('2026-12-09T10:00:00Z') + minutes * MINUTE;
      await alerts.sample();
    };
    return { dropped, rejected, line, at };
  }

  it('the new counter is one of the ingestion alert metrics', () => {
    expect(INGESTION_ALERT_METRICS.pushChangesDropped).toBe('ingestion_push_changes_dropped_total');
  });

  it('is ok with no rise and fires when changes were dropped, clearing after 5 quiet minutes', async () => {
    const s = setup();
    await s.at(0);
    expect(await s.line()).toBe('ingestion_push_changes_lost P3 ok 0');
    s.dropped.inc({ kind: 'slack' }, 3);
    await s.at(1);
    expect(await s.line()).toBe('ingestion_push_changes_lost P3 firing 3');
    for (const m of [2, 3, 4, 5, 6, 7]) await s.at(m);
    expect(await s.line()).toBe('ingestion_push_changes_lost P3 ok 0');
  });

  it('fires when a known kind is rate-limited, but not for other rejections or unknown tokens', async () => {
    const s = setup();
    await s.at(0);
    s.rejected.inc({ kind: 'slack', reason: 'bad-signature' }, 5);
    s.rejected.inc({ kind: 'unknown', reason: 'rate-limited' }, 5);
    await s.at(1);
    expect(await s.line()).toBe('ingestion_push_changes_lost P3 ok 0');
    s.rejected.inc({ kind: 'slack', reason: 'rate-limited' });
    await s.at(2);
    expect(await s.line()).toBe('ingestion_push_changes_lost P3 firing 1');
  });
});

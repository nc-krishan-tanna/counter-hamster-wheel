import { Counter, Gauge } from 'prom-client';
import { describe, expect, it } from 'vitest';
import { createAlerts } from '../src/alerts.ts';
import { createApiMetrics } from '../src/metrics.ts';

const MINUTE = 60_000;

/**
 * Monitoring design, Alerts: `ingestion_storage_errors P2`, `ingestion_breaker_open P2` and
 * `ingestion_push_rejections P3` lines of `/alerts`, from api's own counters (worker-reported
 * storage errors are counted there with operation `worker`).
 */
describe('U8 alert lines', () => {
  function setup() {
    const metrics = createApiMetrics();
    const clock = { now: Date.parse('2026-12-04T10:00:00Z') };
    const alerts = createAlerts(metrics, { now: () => clock.now });
    const storage = new Counter({
      name: 'ingestion_storage_errors_total',
      help: 'test',
      labelNames: ['operation'] as const,
      registers: [metrics.registry],
    });
    const breaker = new Gauge({
      name: 'ingestion_breaker_open',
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
    const line = async (name: string) =>
      (await alerts.report()).split('\n').find((l) => l.startsWith(`${name} `)) ?? '';
    const at = async (minutes: number) => {
      clock.now = Date.parse('2026-12-04T10:00:00Z') + minutes * MINUTE;
      await alerts.sample();
    };
    return { alerts, storage, breaker, rejected, line, at };
  }

  it('ingestion_storage_errors is ok with no rise, and fires when api or worker errors rose in 5 minutes', async () => {
    const s = setup();
    await s.at(0);
    expect(await s.line('ingestion_storage_errors')).toBe('ingestion_storage_errors P2 ok 0');
    s.storage.inc({ operation: 'worker' });
    await s.at(1);
    expect(await s.line('ingestion_storage_errors')).toBe('ingestion_storage_errors P2 firing 1');
    s.storage.inc({ operation: 'put' });
    await s.at(2);
    expect(await s.line('ingestion_storage_errors')).toBe('ingestion_storage_errors P2 firing 2');
    for (const m of [3, 4, 5, 6, 7, 8]) await s.at(m);
    expect(await s.line('ingestion_storage_errors')).toBe('ingestion_storage_errors P2 ok 0');
  });

  it('ingestion_breaker_open fires only once a breaker has been open for 15 minutes', async () => {
    const s = setup();
    await s.at(0);
    expect(await s.line('ingestion_breaker_open')).toBe('ingestion_breaker_open P2 ok 0');
    s.breaker.set({ kind: 'test-fixture' }, 1);
    for (const m of [1, 5, 10, 15]) await s.at(m);
    expect(await s.line('ingestion_breaker_open')).toBe('ingestion_breaker_open P2 ok 1');
    await s.at(16);
    expect(await s.line('ingestion_breaker_open')).toBe('ingestion_breaker_open P2 firing 1');
    s.breaker.set({ kind: 'test-fixture' }, 0);
    await s.at(17);
    expect(await s.line('ingestion_breaker_open')).toBe('ingestion_breaker_open P2 ok 0');
  });

  it('ingestion_push_rejections fires above 100 rejected pushes in 5 minutes', async () => {
    const s = setup();
    await s.at(0);
    s.rejected.inc({ kind: 'unknown', reason: 'unknown-token' }, 100);
    await s.at(1);
    expect(await s.line('ingestion_push_rejections')).toBe('ingestion_push_rejections P3 ok 100');
    s.rejected.inc({ kind: 'test-fixture', reason: 'bad-signature' });
    await s.at(2);
    expect(await s.line('ingestion_push_rejections')).toBe(
      'ingestion_push_rejections P3 firing 101',
    );
  });
});

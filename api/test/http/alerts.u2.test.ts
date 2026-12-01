import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createAlerts } from '../../src/alerts.ts';
import { createApiMetrics } from '../../src/metrics.ts';

/** Monitoring design, alerts: the 1-minute sampler and the private /alerts report. */
describe('alerts', () => {
  const setup = () => {
    const metrics = createApiMetrics();
    let now = 0;
    const alerts = createAlerts(metrics, { now: () => now });
    return {
      metrics,
      alerts,
      tick: async (minutes = 1) => {
        now += minutes * 60_000;
        await alerts.sample();
      },
    };
  };
  const line = (report: string, name: string) =>
    report.split('\n').find((l) => l.startsWith(name)) ?? '';

  it('reports every alert ok with no traffic', async () => {
    const { alerts, tick } = setup();
    await tick();
    const report = await alerts.report();
    for (const name of [
      'signin_failures_high P2 ok',
      'access_check_slow P2 ok',
      'support_session_opened P3 ok',
    ])
      expect(report).toContain(name);
  });

  it('fires sign-in failures above 20% over 10 minutes', async () => {
    const { metrics, alerts, tick } = setup();
    await tick();
    metrics.signins.inc({ method: 'password', outcome: 'ok' }, 6);
    metrics.signins.inc({ method: 'password', outcome: 'refused' }, 4);
    await tick(10);
    expect(line(await alerts.report(), 'signin_failures_high')).toMatch(/firing 0\.4/);
  });

  it('fires a slow access check when p95 is above 4 ms over 15 minutes', async () => {
    const { metrics, alerts, tick } = setup();
    await tick();
    for (let i = 0; i < 100; i += 1) metrics.accessCheck.observe(0.01);
    await tick(15);
    expect(line(await alerts.report(), 'access_check_slow')).toContain('firing');
  });

  it('reports a support session opened as P3 information', async () => {
    const { metrics, alerts, tick } = setup();
    await tick();
    metrics.supportSessionsOpened.inc({ organisation_id: 'o' });
    await tick();
    expect(line(await alerts.report(), 'support_session_opened')).toContain('P3 firing');
  });

  it('is never routed by Caddy', () => {
    const routes = readFileSync(
      new URL('../../../deploy/caddy-routes.caddy', import.meta.url),
      'utf8',
    );
    expect(routes).toMatch(/@private path [^\n]*\/alerts/);
  });
});

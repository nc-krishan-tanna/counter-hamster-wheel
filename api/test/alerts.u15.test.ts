import { describe, expect, it } from 'vitest';
import { createAlerts } from '../src/alerts.ts';
import { createApiMetrics } from '../src/metrics.ts';

const MINUTE = 60_000;

/**
 * U15 OD2 (NFR13.4): `mcp_errors P2` fires when, over the last 10 minutes, at least 20 MCP tool
 * calls were made and more than 5% of them ended `internal`.
 */
describe('U15 mcp_errors alert', () => {
  function setup() {
    const metrics = createApiMetrics();
    const clock = { now: Date.parse('2026-12-16T10:00:00Z') };
    const alerts = createAlerts(metrics, { now: () => clock.now });
    const calls = (tool: string, outcome: string, n: number) => {
      for (let i = 0; i < n; i++) metrics.mcpToolDuration.observe({ tool, outcome }, 0.01);
    };
    const at = async (minutes: number) => {
      clock.now = Date.parse('2026-12-16T10:00:00Z') + minutes * MINUTE;
      await alerts.sample();
    };
    const line = async () =>
      (await alerts.report()).split('\n').find((l) => l.startsWith('mcp_errors ')) ?? '';
    return { calls, at, line };
  }

  it('fires for 2 internal errors in 30 calls (above 5%, at least 20 calls)', async () => {
    const s = setup();
    await s.at(0);
    expect(await s.line()).toBe('mcp_errors P2 ok 0');
    s.calls('search_knowledge', 'ok', 20);
    s.calls('get_item', 'not-found', 8);
    s.calls('ask', 'internal', 1);
    s.calls('get_item', 'internal', 1);
    await s.at(10);
    expect(await s.line()).toBe('mcp_errors P2 firing 0.0667');
  });

  it('stays ok below 20 calls even when all are internal', async () => {
    const s = setup();
    await s.at(0);
    s.calls('get_item', 'internal', 10);
    await s.at(10);
    expect(await s.line()).toBe('mcp_errors P2 ok 1');
  });

  it('stays ok at 4 internal in 100 calls (4%)', async () => {
    const s = setup();
    await s.at(0);
    s.calls('search_knowledge', 'ok', 96);
    s.calls('search_knowledge', 'internal', 4);
    await s.at(10);
    expect(await s.line()).toBe('mcp_errors P2 ok 0.04');
  });
});

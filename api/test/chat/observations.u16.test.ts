import { describe, expect, it } from 'vitest';
import { createChatObservations } from '../../src/chat/observations.ts';
import { createApiMetrics } from '../../src/metrics.ts';

const report = (o: object = {}) => ({
  copyId: 'copy-a',
  sequence: 1,
  questions: 5,
  errors: 1,
  stepOneTotal: 5,
  stepOneSlow: 1,
  refusals: 0,
  lookupRefusals: 0,
  lookupNotFound: 2,
  deliveries: 3,
  deliveryFailures: 1,
  ...o,
});

const total = async (metrics: ReturnType<typeof createApiMetrics>, what: string) => {
  const m = await metrics.registry.getMetricsAsJSON();
  return (
    m.find((x) => x.name === 'chat_reported_total')?.values.find((v) => v.labels.what === what)
      ?.value ?? 0
  );
};

/** Step 10 (OD2): the chatbot's report is checked whole, then added to the api's own counters. */
describe('chat observations', () => {
  it('adds a valid report to the api counters and remembers when it arrived', async () => {
    const metrics = createApiMetrics();
    const obs = createChatObservations(metrics, { now: () => 1_000_000 });
    expect(obs.accept(report())).toBe('accepted');
    expect(await total(metrics, 'questions')).toBe(5);
    expect(await total(metrics, 'delivery_failures')).toBe(1);
    expect(await total(metrics, 'lookup_not_found')).toBe(2);
    expect(obs.lastReportAt()).toBe(1_000_000);
  });

  it('ignores a repeated or older sequence from the same copy, but not another copy', async () => {
    const metrics = createApiMetrics();
    const obs = createChatObservations(metrics);
    obs.accept(report({ sequence: 2 }));
    expect(obs.accept(report({ sequence: 2 }))).toBe('ignored');
    expect(obs.accept(report({ sequence: 1 }))).toBe('ignored');
    expect(obs.accept(report({ copyId: 'copy-b', sequence: 1 }))).toBe('accepted');
    expect(await total(metrics, 'questions')).toBe(10);
  });

  it('refuses a malformed report whole and counts nothing', async () => {
    const metrics = createApiMetrics();
    const obs = createChatObservations(metrics);
    for (const bad of [
      report({ unknownName: 1 }),
      report({ questions: -1 }),
      report({ questions: 100_001 }),
      report({ errors: 1.5 }),
      report({ sequence: 0 }),
      report({ copyId: '' }),
      { ...report(), deliveries: undefined },
      'nope',
      null,
    ])
      expect(() => obs.accept(bad)).toThrow(/validation/i);
    expect(await total(metrics, 'questions')).toBe(0);
    expect(obs.lastReportAt()).toBeUndefined();
  });

  it('carries no label other than the fixed counter names', async () => {
    const metrics = createApiMetrics();
    createChatObservations(metrics).accept(report());
    const m = (await metrics.registry.getMetricsAsJSON()).find(
      (x) => x.name === 'chat_reported_total',
    );
    for (const v of m?.values ?? []) expect(Object.keys(v.labels)).toEqual(['what']);
  });
});

import { describe, expect, it } from 'vitest';
import { createAlerts } from '../src/alerts.ts';
import { createChatObservations } from '../src/chat/observations.ts';
import { createApiMetrics } from '../src/metrics.ts';

const MINUTE = 60_000;
const T0 = Date.parse('2026-12-16T10:00:00Z');

/** U16 OD3 (NFR13.3): the five chat alerts, from the chatbot's reports. */
describe('U16 chat alerts', () => {
  function setup() {
    const metrics = createApiMetrics();
    const clock = { now: T0 };
    const alerts = createAlerts(metrics, { now: () => clock.now });
    const obs = createChatObservations(metrics, { now: () => clock.now });
    let sequence = 0;
    const send = (o: Partial<Record<string, number>> = {}) =>
      obs.accept({
        copyId: 'c1',
        sequence: ++sequence,
        questions: 0,
        errors: 0,
        stepOneTotal: 0,
        stepOneSlow: 0,
        refusals: 0,
        lookupRefusals: 0,
        lookupNotFound: 0,
        deliveries: 0,
        deliveryFailures: 0,
        ...o,
      });
    const at = async (minutes: number) => {
      clock.now = T0 + minutes * MINUTE;
      await alerts.sample();
    };
    const line = async (name: string) =>
      (await alerts.report()).split('\n').find((l) => l.startsWith(`${name} `)) ?? '';
    return { send, at, line };
  }

  it('chat_step1_slow: over 5% of at least 10 questions over budget', async () => {
    const s = setup();
    await s.at(0);
    s.send({ stepOneTotal: 9, stepOneSlow: 9 });
    await s.at(10);
    expect(await s.line('chat_step1_slow')).toBe('chat_step1_slow P2 ok 0'); // under 10 questions
    s.send({ stepOneTotal: 91, stepOneSlow: 0 });
    await s.at(11);
    expect(await s.line('chat_step1_slow')).toBe('chat_step1_slow P2 firing 0.09');
  });

  it('chat_step1_slow stays ok at exactly 5%', async () => {
    const s = setup();
    await s.at(0);
    s.send({ stepOneTotal: 100, stepOneSlow: 5 });
    await s.at(10);
    expect(await s.line('chat_step1_slow')).toBe('chat_step1_slow P2 ok 0.05');
  });

  it('chat_errors: over 10% of at least 10 questions end in error', async () => {
    const s = setup();
    await s.at(0);
    s.send({ questions: 9, errors: 9 });
    await s.at(5);
    expect(await s.line('chat_errors')).toBe('chat_errors P2 ok 0');
    s.send({ questions: 11, errors: 0 });
    await s.at(6);
    expect(await s.line('chat_errors')).toBe('chat_errors P2 firing 0.45');
    const calm = setup();
    await calm.at(0);
    calm.send({ questions: 100, errors: 10 });
    await calm.at(5);
    expect(await calm.line('chat_errors')).toBe('chat_errors P2 ok 0.1');
  });

  it('chat_delivery_failing: over 10% of at least 10 deliveries fail', async () => {
    const s = setup();
    await s.at(0);
    s.send({ deliveries: 10, deliveryFailures: 2 });
    await s.at(5);
    expect(await s.line('chat_delivery_failing')).toBe('chat_delivery_failing P2 firing 0.2');
    const few = setup();
    await few.at(0);
    few.send({ deliveries: 5, deliveryFailures: 5 });
    await few.at(5);
    expect(await few.line('chat_delivery_failing')).toBe('chat_delivery_failing P2 ok 0');
  });

  it('chat_lookup_refusals: over 100 not-found lookups in 15 minutes (P3)', async () => {
    const s = setup();
    await s.at(0);
    s.send({ lookupNotFound: 100 });
    await s.at(10);
    expect(await s.line('chat_lookup_refusals')).toBe('chat_lookup_refusals P3 ok 100');
    s.send({ lookupNotFound: 1 });
    await s.at(11);
    expect(await s.line('chat_lookup_refusals')).toBe('chat_lookup_refusals P3 firing 101');
  });

  it('chat_reports_missing: quiet until a report arrives, then fires after 2 minutes without one', async () => {
    const s = setup();
    await s.at(0);
    await s.at(5);
    expect(await s.line('chat_reports_missing')).toBe('chat_reports_missing P2 ok 0');
    s.send(); // arrives at minute 5
    await s.at(6);
    expect(await s.line('chat_reports_missing')).toBe('chat_reports_missing P2 ok 1');
    await s.at(7);
    expect(await s.line('chat_reports_missing')).toBe('chat_reports_missing P2 ok 2');
    await s.at(8.5);
    expect(await s.line('chat_reports_missing')).toBe('chat_reports_missing P2 firing 3.5');
    s.send(); // arrives at minute 8.5
    await s.at(9);
    expect(await s.line('chat_reports_missing')).toBe('chat_reports_missing P2 ok 0.5');
  });
});

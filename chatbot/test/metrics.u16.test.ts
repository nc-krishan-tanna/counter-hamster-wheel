import { describe, expect, it } from 'vitest';
import { createMetrics } from '../src/metrics.ts';

/** Step 10 (NFR13.2, SD7): metric names, bounded labels, and the report the api turns into alerts. */
describe('chatbot metrics', () => {
  const make = () => createMetrics({ copyId: 'copy-a', queue: () => ({ running: 2, waiting: 1 }) });

  it('exposes the named series with platform and outcome labels only', async () => {
    const m = make();
    m.question('slack', 'answered');
    m.stepOne('slack', 1.2, false);
    m.stepOne('teams', 5, true);
    m.stepTwo('slack', 8);
    m.refusal('signature');
    m.lookup('limited');
    m.delivery('delivered');
    const text = await m.registry.metrics();
    for (const line of [
      'ce_chat_questions_total{platform="slack",outcome="answered"} 1',
      'ce_chat_refusals_total{reason="signature"} 1',
      'ce_chat_lookups_total{result="limited"} 1',
      'ce_chat_deliveries_total{outcome="delivered"} 1',
      'ce_chat_step1_skipped_total{platform="teams"} 1',
      'ce_chat_queue_running 2',
      'ce_chat_queue_waiting 1',
    ])
      expect(text).toContain(line);
    expect(text).toMatch(/ce_chat_step1_seconds_bucket\{le="5",platform="slack"\} 1/);
  });

  // PD5: the load scenario reads the chatbot's memory and CPU from its own /metrics.
  it('exposes process memory and CPU for the load scenario', async () => {
    const text = await make().registry.metrics();
    expect(text).toMatch(/^process_resident_memory_bytes \d+/m);
    expect(text).toMatch(/^process_cpu_seconds_total \d/m);
  });

  it('reports what happened since the last report, in sequence, from this copy', () => {
    const m = make();
    m.question('slack', 'answered');
    m.question('slack', 'error');
    m.stepOne('slack', 9, false);
    m.stepOne('slack', 1, false);
    m.refusal('signature');
    m.lookup('limited');
    m.delivery('failed');
    m.delivery('delivered');
    const first = m.report();
    expect(first).toMatchObject({
      copyId: 'copy-a',
      sequence: 1,
      questions: 2,
      errors: 1,
      stepOneTotal: 2,
      stepOneSlow: 1,
      refusals: 1,
      lookupRefusals: 1,
      deliveries: 2,
      deliveryFailures: 1,
    });
    const second = m.report();
    expect(second).toMatchObject({
      sequence: 2,
      questions: 0,
      errors: 0,
      stepOneSlow: 0,
      deliveries: 0,
    });
  });
});

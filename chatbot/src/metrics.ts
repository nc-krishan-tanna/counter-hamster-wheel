/**
 * The chatbot's metrics (NFR13.2, SD7): prom-client series with bounded labels (platform, outcome,
 * reason; never an organisation, person or question) and a periodic report to the api, which turns
 * it into alerts. The report carries this copy's id and a sequence number so the api can spot a
 * copy that stopped reporting.
 */
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';
import type { FlowMetrics, Outcome } from './answer.ts';
import type { LookupResult } from './keys.ts';
import type { Platform, RefusalReason } from './types.ts';

const BUCKETS = [0.5, 1, 2, 4.5, 5, 10, 25, 30];
/** The step 1 budget; a step taking longer is "slow" for the alert. */
export const STEP_ONE_SLOW_SECONDS = 4.5;

export interface ChatReport {
  copyId: string;
  sequence: number;
  questions: number;
  errors: number;
  stepOneTotal: number;
  stepOneSlow: number;
  refusals: number;
  lookupRefusals: number;
  lookupNotFound: number;
  deliveries: number;
  deliveryFailures: number;
}

export function createMetrics(o: {
  copyId: string;
  queue: () => { running: number; waiting: number };
  registry?: Registry;
}) {
  const registry = o.registry ?? new Registry();
  // Process memory and CPU: the limits in the performance design (PD5) are read from here.
  collectDefaultMetrics({ register: registry });
  const reg = [registry];
  const questions = new Counter({
    name: 'ce_chat_questions_total',
    help: 'Questions by platform and outcome',
    labelNames: ['platform', 'outcome'],
    registers: reg,
  });
  const step1 = new Histogram({
    name: 'ce_chat_step1_seconds',
    help: 'Step 1 (closest item) time',
    labelNames: ['platform'],
    buckets: BUCKETS,
    registers: reg,
  });
  const step1Skipped = new Counter({
    name: 'ce_chat_step1_skipped_total',
    help: 'Step 1 skipped for time',
    labelNames: ['platform'],
    registers: reg,
  });
  const step2 = new Histogram({
    name: 'ce_chat_step2_seconds',
    help: 'Step 2 (AI answer) time',
    labelNames: ['platform'],
    buckets: BUCKETS,
    registers: reg,
  });
  const refusals = new Counter({
    name: 'ce_chat_refusals_total',
    help: 'Inbound requests refused',
    labelNames: ['reason'],
    registers: reg,
  });
  const lookups = new Counter({
    name: 'ce_chat_lookups_total',
    help: 'Key lookups by result',
    labelNames: ['result'],
    registers: reg,
  });
  const deliveries = new Counter({
    name: 'ce_chat_deliveries_total',
    help: 'Notification deliveries by outcome',
    labelNames: ['outcome'],
    registers: reg,
  });
  new Gauge({
    name: 'ce_chat_queue_running',
    help: 'Answers running now',
    registers: reg,
    collect() {
      this.set(o.queue().running);
    },
  });
  new Gauge({
    name: 'ce_chat_queue_waiting',
    help: 'Answers waiting',
    registers: reg,
    collect() {
      this.set(o.queue().waiting);
    },
  });

  // Counts since the last report (the series above are cumulative, the report is a delta).
  const since = {
    questions: 0,
    errors: 0,
    stepOneTotal: 0,
    stepOneSlow: 0,
    refusals: 0,
    lookupRefusals: 0,
    lookupNotFound: 0,
    deliveries: 0,
    deliveryFailures: 0,
  };
  let sequence = 0;

  const flow: FlowMetrics = {
    question(platform: Platform, outcome: Outcome) {
      questions.inc({ platform, outcome });
      since.questions += 1;
      if (outcome === 'error') since.errors += 1;
    },
    stepOne(platform: Platform, seconds: number, skipped: boolean) {
      step1.observe({ platform }, seconds);
      if (skipped) step1Skipped.inc({ platform });
      since.stepOneTotal += 1;
      if (skipped || seconds > STEP_ONE_SLOW_SECONDS) since.stepOneSlow += 1;
    },
    stepTwo(platform: Platform, seconds: number) {
      step2.observe({ platform }, seconds);
    },
  };

  return {
    registry,
    ...flow,
    refusal(reason: RefusalReason) {
      refusals.inc({ reason });
      since.refusals += 1;
    },
    lookup(result: LookupResult) {
      lookups.inc({ result });
      if (result === 'limited') since.lookupRefusals += 1;
      if (result === 'not-found') since.lookupNotFound += 1;
    },
    delivery(outcome: 'delivered' | 'skipped' | 'failed') {
      deliveries.inc({ outcome });
      if (outcome !== 'skipped') since.deliveries += 1;
      if (outcome === 'failed') since.deliveryFailures += 1;
    },
    /** The delta since the last call, stamped with this copy and the next sequence number. */
    report(): ChatReport {
      sequence += 1;
      const report = { copyId: o.copyId, sequence, ...since };
      for (const k of Object.keys(since) as (keyof typeof since)[]) since[k] = 0;
      return report;
    },
  };
}

export type Metrics = ReturnType<typeof createMetrics>;

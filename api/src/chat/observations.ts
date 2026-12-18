/**
 * OD2: the chatbot's 15-second report. It is checked whole (fixed names, whole numbers 0 to
 * 100,000), a repeated or older sequence from the same copy is ignored, and what passes is added
 * to the api's own `chat_reported_total{what}` so the alert checker reads it like any other
 * counter. No label carries an id.
 */
import { z } from 'zod';
import { ProblemError } from '../domain/errors.ts';
import type { ApiMetrics } from '../metrics.ts';

const count = z.number().int().min(0).max(100_000);
const reportSchema = z
  .object({
    copyId: z.string().min(1).max(64),
    sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    questions: count,
    errors: count,
    stepOneTotal: count,
    stepOneSlow: count,
    refusals: count,
    lookupRefusals: count,
    lookupNotFound: count,
    deliveries: count,
    deliveryFailures: count,
  })
  .strict();

/** The counter label for each reported number. */
const WHAT = {
  questions: 'questions',
  errors: 'errors',
  stepOneTotal: 'step1_total',
  stepOneSlow: 'step1_slow',
  refusals: 'refusals',
  lookupRefusals: 'lookup_refusals',
  lookupNotFound: 'lookup_not_found',
  deliveries: 'deliveries',
  deliveryFailures: 'delivery_failures',
} as const;

export function createChatObservations(metrics: ApiMetrics, options: { now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  const lastSequence = new Map<string, number>();
  let lastAt: number | undefined;
  return {
    accept(body: unknown): 'accepted' | 'ignored' {
      const parsed = reportSchema.safeParse(body);
      if (!parsed.success)
        throw new ProblemError(
          'validation-failed',
          parsed.error.issues.slice(0, 20).map((i) => ({
            field: i.path.map(String).join('.') || 'body',
            message: 'Not valid.',
          })),
        );
      const r = parsed.data;
      lastAt = now(); // a copy that reports at all is alive, even if this one repeats
      metrics.chatLastReport.set(lastAt / 1000);
      if (r.sequence <= (lastSequence.get(r.copyId) ?? 0)) return 'ignored';
      if (lastSequence.size > 100) lastSequence.clear();
      lastSequence.set(r.copyId, r.sequence);
      for (const [field, what] of Object.entries(WHAT) as [keyof typeof WHAT, string][])
        if (r[field] > 0) metrics.chatReported.inc({ what }, r[field]);
      return 'accepted';
    },
    lastReportAt: () => lastAt,
  };
}

export type ChatObservations = ReturnType<typeof createChatObservations>;

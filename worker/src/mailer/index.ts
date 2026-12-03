/**
 * The `email.send` job type (U2; reliability design NFR10.2): payload `{ kind, subjectId }`, ids
 * only. At send time the handler reads the message from the api's internal address, so an erased
 * person is never mailed and no address waits in the queue; then hands it to the `Mailer` with a
 * 10-second timeout. A provider 429 or 5xx is retried (C3 backoff); any other 4xx dead-letters.
 */
import type { Job } from '@ce/api/jobs/job-queue';
import { Counter, type Registry } from 'prom-client';
import type { MailConfig } from '../config.ts';
import { mailpitMailer } from './mailpit.ts';
import { resendClient, resendMailer } from './resend.ts';
import { MailerError, type EmailMessage, type Mailer } from './types.ts';

export { mailpitMailer, resendMailer, MailerError, type EmailMessage, type Mailer };

/** The configured provider (worker/src/config.ts `mailConfig`). */
export const mailerFor = (c: MailConfig): Mailer =>
  c.provider === 'mailpit'
    ? mailpitMailer({ url: c.mailpitUrl ?? '', from: c.from })
    : resendMailer({ client: resendClient(c.apiKey ?? ''), from: c.from });

/** U2's kinds, and U7's `notification` (W2: inbox notices sent by email). */
export const EMAIL_KINDS = ['invitation', 'verification', 'reset', 'notification'] as const;
const SEND_TIMEOUT_MS = 10_000;

/** A failure the runner retries (`retryable`) or dead-letters at once; code and message only. */
const failure = (code: string, retryable: boolean) =>
  Object.assign(new Error(code), { code, retryable });

export function createEmailMetrics(registry: Registry) {
  return {
    jobs: new Counter({
      name: 'ce_email_jobs_total',
      help: 'Email jobs by kind and result (sent, retried, dead_lettered)',
      labelNames: ['kind', 'result'] as const,
      registers: [registry],
    }),
  };
}

export type EmailLookup = (
  organisationId: string,
  kind: string,
  subjectId: string,
) => Promise<EmailMessage | null>;

export function createEmailSendHandler(deps: {
  lookup: EmailLookup;
  mailer: Mailer;
  metrics: ReturnType<typeof createEmailMetrics>;
  timeoutMs?: number;
}) {
  return async (job: Job) => {
    const payload = job.payload as Record<string, unknown>;
    const { kind, subjectId } = payload;
    if (
      Object.keys(payload).sort().join() !== 'kind,subjectId' ||
      !EMAIL_KINDS.includes(kind as (typeof EMAIL_KINDS)[number]) ||
      typeof subjectId !== 'string'
    ) {
      deps.metrics.jobs.inc({ kind: 'unknown', result: 'dead_lettered' });
      throw failure('bad-payload', false);
    }
    const fail = (code: string, retryable: boolean) => {
      const last = !retryable || job.attempts >= job.maxAttempts;
      deps.metrics.jobs.inc({ kind: kind as string, result: last ? 'dead_lettered' : 'retried' });
      return failure(code, retryable);
    };
    const message = await deps.lookup(job.organisationId, kind as string, subjectId).catch(() => {
      throw fail('lookup-failed', true);
    });
    if (!message) return; // erased, cancelled or already verified: nothing to send
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? SEND_TIMEOUT_MS);
    try {
      await deps.mailer.send(message, controller.signal);
      deps.metrics.jobs.inc({ kind: kind as string, result: 'sent' });
    } catch (error) {
      if (controller.signal.aborted) throw fail('mail-timeout', true);
      const status = error instanceof MailerError ? error.status : 0;
      const retryable = status === 0 || status === 429 || status >= 500;
      throw fail(status ? `mail-${status}` : 'mail-failed', retryable);
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Reads the message from the api's internal address with the worker's system credential (C1). */
export function apiLookup(config: { apiUrl: string; systemToken: string }): EmailLookup {
  return async (organisationId, kind, subjectId) => {
    const res = await fetch(
      `${config.apiUrl}/internal/emails/${encodeURIComponent(kind)}/${encodeURIComponent(subjectId)}`,
      {
        headers: {
          authorization: `Bearer ${config.systemToken}`,
          'x-organisation-id': organisationId,
        },
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      },
    );
    if (res.status === 404) return null;
    if (!res.ok) throw failure('lookup-failed', true);
    return (await res.json()) as EmailMessage;
  };
}

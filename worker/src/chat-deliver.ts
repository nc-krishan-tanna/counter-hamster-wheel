/**
 * The `notification.deliver` job type (U16 RD2): payload `{ notificationId }`, the organisation
 * on the job. The worker holds no chat keys; it asks the chatbot's private address to post, and
 * the runner's C3 backoff retries anything the chatbot reports as failed or unavailable.
 */
import type { Job } from '@ce/api/jobs/job-queue';

const TIMEOUT_MS = 30_000;
const failure = (code: string, retryable: boolean) =>
  Object.assign(new Error(code), { code, retryable });

export function createChatDeliverHandler(config: { chatbotUrl: string; systemToken: string }) {
  return async (job: Job) => {
    const payload = job.payload as Record<string, unknown>;
    if (
      Object.keys(payload).join() !== 'notificationId' ||
      typeof payload.notificationId !== 'string'
    )
      throw failure('bad-payload', false);
    let res: Response;
    try {
      res = await fetch(`${config.chatbotUrl}/internal/deliveries`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${config.systemToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          organisationId: job.organisationId,
          notificationId: payload.notificationId,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw failure('chatbot-unreachable', true);
    }
    if (res.ok || res.status === 410) return; // delivered, or already sent / the person's reference is gone
    throw failure(`chatbot-${res.status}`, res.status === 429 || res.status >= 500);
  };
}

/**
 * Notification delivery (BR6, RD2): the worker's `notification.deliver` job calls this. The api
 * hands over the text, the person's direct-message reference and the workspace keys; the chatbot
 * posts, then tells the api it was delivered so a retry never sends it twice.
 */
import { ApiError, type ApiClient } from './api-client.ts';
import type { Card } from './content.ts';
import type { Replier, ReplyTarget } from './reply/index.ts';

export type DeliverOutcome = 'delivered' | 'skipped' | 'failed';

export function createDeliver(d: { api: ApiClient; replier: Replier }) {
  return async (job: {
    organisationId: string;
    notificationId: string;
  }): Promise<DeliverOutcome> => {
    let read: Awaited<ReturnType<ApiClient['notification']>>;
    try {
      read = await d.api.notification(job.organisationId, job.notificationId);
    } catch (error) {
      // Gone, erased, already sent or not for chat any more: nothing to retry.
      if (
        error instanceof ApiError &&
        (error.status === 404 || error.status === 409 || error.status === 410)
      )
        return 'skipped';
      return 'failed';
    }
    const dm = read.dmReference;
    const target: ReplyTarget | null =
      read.platform === 'slack' && dm.channelId
        ? { kind: 'slack-dm', channelId: dm.channelId }
        : read.platform === 'teams' && dm.serviceUrl && dm.conversationId
          ? { kind: 'teams-dm', serviceUrl: dm.serviceUrl, conversationId: dm.conversationId }
          : null;
    if (!target) return 'skipped';
    const card: Card = {
      lines: [read.text],
      link: { label: 'Open in Context Engine', url: read.url },
    };
    if (!(await d.replier.session(read.link, target).send(card))) return 'failed';
    try {
      await d.api.delivered(job.organisationId, job.notificationId);
    } catch {
      // Posted but not recorded: the api answers "already sent" next time only if recorded, so retry later.
      return 'failed';
    }
    return 'delivered';
  };
}

export type Deliver = ReturnType<typeof createDeliver>;

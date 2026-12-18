/** BR3: the "Raise a gap" button. The request is made as the person who clicked, only if they are the one who asked. */
import type { ApiClient } from './api-client.ts';
import { ERROR_CARD, gapDeclinedCard, gapRaisedCard } from './content.ts';
import { MAX_QUESTION } from './answer.ts';
import type { Replier, ReplyTarget } from './reply/index.ts';
import type { Link, Platform } from './types.ts';

export type GapOutcome = 'raised' | 'declined' | 'refused' | 'error';

export function createGapHandler(d: { api: ApiClient; replier: Replier }) {
  return {
    async handle(i: {
      platform: Platform;
      organisationId: string;
      link: Link;
      userId: string;
      /** The button's value: `{ q, u }`. */
      value: string;
      target: ReplyTarget;
    }): Promise<GapOutcome> {
      let parsed: { q?: unknown; u?: unknown };
      try {
        parsed = JSON.parse(i.value) as { q?: unknown; u?: unknown };
      } catch {
        return 'refused';
      }
      if (typeof parsed.q !== 'string' || parsed.u !== i.userId || parsed.q.length > MAX_QUESTION)
        return 'refused';
      const session = d.replier.session(i.link, i.target);
      if (parsed.q === '') {
        await session.send(gapDeclinedCard);
        return 'declined';
      }
      try {
        await d.api.gap(
          i.organisationId,
          {
            platform: i.platform,
            externalWorkspaceId: i.link.externalWorkspaceId,
            externalUserId: i.userId,
          },
          parsed.q,
        );
      } catch {
        await session.send(ERROR_CARD);
        return 'error';
      }
      await session.send(gapRaisedCard);
      return 'raised';
    },
  };
}

export type GapHandler = ReturnType<typeof createGapHandler>;

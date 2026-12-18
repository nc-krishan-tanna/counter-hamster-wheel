/**
 * The two-step answer (SD1, BR2): step 1 posts the closest approved item (search + item text,
 * within a 4.5 s budget); step 2 posts the AI-written answer (25 s). Every knowledge call is made
 * as the matched person (`X-Acting-Chat-Identity`), so what comes back is what they may see.
 */
import { ApiError, type Acting, type ApiClient } from './api-client.ts';
import {
  answerCard,
  BUSY_CARD,
  closestCard,
  EMPTY_CARD,
  ERROR_CARD,
  noAnswerCard,
  noMatchCard,
  SUSPENDED_CARD,
  TOO_LONG_CARD,
  UNMATCHED_CARD,
  type Card,
} from './content.ts';
import type { Replier, ReplyTarget } from './reply/index.ts';
import type { DmReference, Link, Platform } from './types.ts';

export const MAX_QUESTION = 1_500;

export interface Question {
  platform: Platform;
  organisationId: string;
  link: Link;
  userId: string;
  text: string;
  arrivedAt: number;
  target: ReplyTarget;
  /** The person's direct-message reference, when this question arrived in one. */
  dmReference?: DmReference | undefined;
  /** Where the person can be looked up (Teams needs a conversation to read a member). */
  teams?: { serviceUrl: string; conversationId: string };
}

export type Outcome =
  | 'answered'
  | 'no-match'
  | 'unavailable'
  | 'error'
  | 'unmatched'
  | 'suspended'
  | 'invalid'
  | 'busy';

export interface Budgets {
  stepOneMs: number;
  searchMs: number;
  itemMs: number;
  answerMs: number;
}
export const DEFAULT_BUDGETS: Budgets = {
  stepOneMs: 4_500,
  searchMs: 2_500,
  itemMs: 1_500,
  answerMs: 25_000,
};

export interface FlowMetrics {
  question(platform: Platform, outcome: Outcome): void;
  stepOne(platform: Platform, seconds: number, skipped: boolean): void;
  stepTwo(platform: Platform, seconds: number): void;
}

const within = (ms: number, outer: AbortSignal) =>
  AbortSignal.any([AbortSignal.timeout(ms), outer]);

export function createFlow(d: {
  api: ApiClient;
  replier: Replier;
  metrics: FlowMetrics;
  budgets?: Partial<Budgets>;
}) {
  const budgets = { ...DEFAULT_BUDGETS, ...d.budgets };

  async function run(q: Question): Promise<Outcome> {
    const session = d.replier.session(q.link, q.target);
    const finish = async (card: Card | null, outcome: Outcome): Promise<Outcome> => {
      if (card) await session.send(card);
      d.metrics.question(q.platform, outcome);
      return outcome;
    };

    const text = q.text.trim();
    if (!text) return finish(EMPTY_CARD, 'invalid');
    if (text.length > MAX_QUESTION) return finish(TOO_LONG_CARD, 'invalid');

    const acting: Acting = {
      platform: q.platform,
      externalWorkspaceId: q.link.externalWorkspaceId,
      externalUserId: q.userId,
    };
    const org = q.organisationId;

    // Who is asking (BR4): the api matches the platform person to a Context Engine person.
    try {
      const first = await d.api.identity(org, {
        ...acting,
        ...(q.dmReference ? { dmReference: q.dmReference } : {}),
      });
      if (first.needsRefresh) {
        const email = await d.replier.email(q.link, q.userId, q.teams);
        if (!email) return finish(UNMATCHED_CARD, 'unmatched');
        await d.api.identity(org, {
          ...acting,
          email,
          ...(q.dmReference ? { dmReference: q.dmReference } : {}),
        });
      }
    } catch (error) {
      return finish(...refused(error));
    }

    // Step 1: the closest approved item.
    const started = Date.now();
    const stepOne = AbortSignal.timeout(budgets.stepOneMs);
    let posted = false;
    let skipped = false;
    let found = true;
    try {
      const { results } = await d.api.search(org, acting, text, within(budgets.searchMs, stepOne));
      const top = results[0];
      if (!top) found = false;
      else {
        const content = await d.api
          .item(org, acting, top.itemId, within(budgets.itemMs, stepOne))
          .then((i) => i.content)
          .catch(() => null); // the title stands in for the quote
        if (stepOne.aborted) throw new ApiError(0);
        posted = await session.send(closestCard(top, content));
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) return finish(...refused(error));
      if (error instanceof ApiError && error.unavailable && !stepOne.aborted && error.status !== 0)
        return finish(ERROR_CARD, 'error');
      skipped = true; // out of budget or an unreadable answer: carry on with step 2 alone
    }
    d.metrics.stepOne(q.platform, (Date.now() - started) / 1000, skipped);

    if (!found) return finish(noMatchCard(text, q.userId), 'no-match');

    // Step 2: the AI-written answer.
    const two = Date.now();
    let outcome: Outcome = 'answered';
    try {
      const a = await d.api.answer(org, acting, text, AbortSignal.timeout(budgets.answerMs));
      if (a.status === 'answered' && a.answer) await session.send(answerCard(a));
      else if (a.status === 'no-match') {
        await session.send(noAnswerCard(text, q.userId));
        outcome = 'no-match';
      } else outcome = 'unavailable';
    } catch {
      if (!posted) {
        d.metrics.stepTwo(q.platform, (Date.now() - two) / 1000);
        return finish(ERROR_CARD, 'error');
      }
    }
    d.metrics.stepTwo(q.platform, (Date.now() - two) / 1000);

    // A new Teams one-to-one conversation is remembered for later notifications (BR1.5).
    if (session.dmReference && !q.dmReference)
      await d.api
        .identity(org, { ...acting, dmReference: session.dmReference })
        .catch(() => undefined);
    return finish(null, outcome);
  }

  return { run, busy: BUSY_CARD };
}

export type Flow = ReturnType<typeof createFlow>;

function refused(error: unknown): [Card, Outcome] {
  if (error instanceof ApiError && error.status === 403)
    return error.code === 'organisation-suspended'
      ? [SUSPENDED_CARD, 'suspended']
      : [UNMATCHED_CARD, 'unmatched'];
  return [ERROR_CARD, 'error'];
}

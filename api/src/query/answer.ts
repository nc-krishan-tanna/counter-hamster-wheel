/**
 * WF2 answer (BR1.2, BR3.1 to BR3.7, BR4.1; AC3.6.3, AC4.1.1, AC4.4.1, AC4.4.3; NFR5.6, NFR6.1,
 * NFR10.1, NFR10.2). The first 8 readable results' approved text goes to the model, which says
 * whether they answer the question; a citation is kept only if it names an item that was sent. A
 * model that is down, slow, busy or gives invalid output is a normal `unavailable` result with the
 * search results, never retried. Nothing is stored; logs and metrics carry counts and statuses only.
 */
import { z } from 'zod';
import type { Principal } from '../access/principal.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import { KnowledgeGraphReader } from '../knowledge-graph/index.ts';
import { BUDGETS, startDeadline, type Deadline } from './deadline.ts';
import { answerOutput, answerPrompt, type PromptItem, type Turn } from './prompt.ts';
import { parseInput, text, type ItemUrl, type QueryContext, type Search } from './search.ts';
import { QUERY_LIMITS, type Answer, type Citation, type SearchResult } from './types.ts';

const answerInput = z.object({ question: text(QUERY_LIMITS.question) }).strict();

export const citationOf = (r: SearchResult): Citation => ({
  itemId: r.itemId,
  title: r.title,
  owners: r.owners,
  sources: r.sources,
  freshness: r.freshness,
  lastReviewedAt: r.lastReviewedAt,
  pendingChange: r.pendingChange,
  url: r.url,
  status: 'approved',
  usedVersion: 'approved',
});

const noMatch = (question: string, results: SearchResult[]): Answer => ({
  status: 'no-match',
  aiGenerated: false,
  citations: [],
  citationsDropped: 0,
  results,
  gapOffer: { question },
});

const unavailable = (results: SearchResult[], citationsDropped = 0): Answer => ({
  status: 'unavailable',
  aiGenerated: false,
  citations: [],
  citationsDropped,
  results,
});

/** BR1.2: the current approved text of the results, with their owners' names, for the prompt. */
export async function promptItems(
  ctx: QueryContext,
  organisationId: string,
  results: SearchResult[],
): Promise<PromptItem[]> {
  const records = await withOrganisation(
    ctx.db,
    organisationId,
    (trx) =>
      KnowledgeGraphReader.getItems(
        trx,
        results.map((r) => r.itemId),
      ),
    { readOnly: true },
  );
  const byId = new Map(records.flatMap((r) => ('type' in r ? [[r.itemId, r] as const] : [])));
  return results.flatMap((r) => {
    const item = byId.get(r.itemId);
    return item
      ? [
          {
            itemId: r.itemId,
            type: r.type,
            title: item.title,
            content: item.content.slice(0, QUERY_LIMITS.answerItemContent),
            why: item.why,
            owners: r.owners.map((o) => o.name ?? o.kind),
          },
        ]
      : [];
  });
}

/**
 * WF2 steps 2 to 10 for a question already checked: shared by `POST /query/answers` and a
 * conversation question (which passes its last messages as context).
 */
export async function answerQuestion(
  ctx: QueryContext,
  search: Search,
  principal: Principal,
  question: string,
  itemUrl: ItemUrl,
  deadline: Deadline,
  conversation: Turn[] = [],
): Promise<Answer> {
  const started = performance.now();
  const organisationId = principal.organisationId;
  const results = await search.forQuestion(principal, question, itemUrl, deadline);
  const finish = (a: Answer) => {
    ctx.log({
      msg: 'answer',
      organisationId,
      status: a.status,
      results: a.results.length,
      citations: a.citations.length,
      dropped: a.citationsDropped,
      ms: Math.round(performance.now() - started),
    });
    return a;
  };
  // BR3.6: search alone proves nothing matches; the model is not asked.
  if (results.length === 0) return finish(noMatch(question, results));

  const timeoutMs = deadline.budget(BUDGETS.answer);
  if (timeoutMs === 0) return finish(unavailable(results));
  const items = await promptItems(ctx, organisationId, results);
  const outcome = await ctx.metrics.timed('answer-model', () =>
    ctx.gateway.forOrganisation(organisationId).complete({
      task: 'answer',
      prompt: answerPrompt(question, items, conversation),
      outputSchema: answerOutput,
      timeoutMs,
      pool: 'ask',
    }),
  );
  if (outcome.status !== 'ok') return finish(unavailable(results));
  if (!outcome.output.answers || outcome.output.citations.length === 0)
    return finish(noMatch(question, results));

  // BR3.3, NFR5.6: only items that were sent, each once; the rest are dropped and counted.
  const sent = new Map(results.map((r) => [r.itemId, r]));
  const kept: Citation[] = [];
  let dropped = 0;
  for (const c of outcome.output.citations) {
    const r = sent.get(c.itemId);
    if (!r || !items.some((i) => i.itemId === c.itemId)) dropped += 1;
    else if (!kept.some((k) => k.itemId === c.itemId)) kept.push(citationOf(r));
  }
  if (dropped > 0) ctx.metrics.dropped.inc(dropped);
  // Every citation named an unsent item: the answer is not trusted (security design).
  if (kept.length === 0) return finish(unavailable(results, dropped));
  return finish({
    status: 'answered',
    answer: (outcome.output.answer ?? '').slice(0, QUERY_LIMITS.answerText),
    aiGenerated: true,
    citations: kept,
    citationsDropped: dropped,
    results,
  });
}

export function createAnswerer(ctx: QueryContext, search: Search, deadlineMs?: number) {
  /** `POST /query/answers` (WF2). */
  return async function answer(
    principal: Principal,
    input: unknown,
    itemUrl: ItemUrl,
  ): Promise<Answer> {
    const { question } = parseInput(answerInput, input);
    return answerQuestion(ctx, search, principal, question, itemUrl, startDeadline(deadlineMs));
  };
}

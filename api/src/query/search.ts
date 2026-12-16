/**
 * WF1 search and WF2 steps 2 and 3 (BR1.1, BR1.2, BR2.1 to BR2.3, BR3.2; NFR2.4, NFR5.1). U3's
 * full-text search inside the caller's organisation, readable items only, each labelled with its
 * owners' names, sources (restricted ones as U3's item page shows them), freshness, last review,
 * whether a change is pending (the label only, never its text) and its web address. Owners' names
 * and the labels are read in one batched query each, never one per result.
 */
import { sql } from 'kysely';
import { z } from 'zod';
import type { Principal } from '../access/principal.ts';
import type { AiGateway } from '../ai-gateway/index.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import { ProblemError, type FieldError } from '../domain/errors.ts';
import { check } from '../identity/index.ts';
import { KnowledgeGraphReader, freshnessOf, visibleSources } from '../knowledge-graph/index.ts';
import { displayNames } from '../repo/principals.ts';
import { BUDGETS, type Deadline } from './deadline.ts';
import type { QueryMetrics } from './metrics.ts';
import { searchTermsOutput, searchTermsPrompt } from './prompt.ts';
import { QUERY_LIMITS, type SearchResult } from './types.ts';

export interface QueryContext {
  db: Db;
  gateway: AiGateway;
  metrics: QueryMetrics;
  /** One structured line per call (ids, counts, statuses and timings only). */
  log: (line: Record<string, unknown>) => void;
  now: () => Date;
}

/** The web address of an item, from the organisation's address (set by the route). */
export type ItemUrl = (itemId: string) => string;

/** NFR5.8: refused naming the field, never quoting the input (NFR6.1). */
export function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  const errors: FieldError[] = parsed.error.issues.map((i) => ({
    field: i.path.map(String).join('.') || 'request',
    message: 'Missing or not valid.',
  }));
  throw new ProblemError('validation-failed', errors);
}

/** Text that is not blank once trimmed. */
export const text = (max: number) =>
  z
    .string()
    .max(max)
    .refine((s) => s.trim() !== '');

const searchInput = z.object({
  q: text(QUERY_LIMITS.searchText),
  type: z.string().max(40).optional(),
  limit: z.number().int().min(1).max(QUERY_LIMITS.searchMax).optional(),
});

/** BR1.1: the caller's role may read the knowledge; an item they may not read is simply absent. */
export const readable = <T>(principal: Principal, items: T[]): T[] =>
  check(principal, 'read').allow ? items : [];

interface Hit {
  itemId: string;
  type: string;
  title: string;
  owners: { kind: 'user' | 'group' | 'agent'; ref_id: string }[];
  sources: Parameters<typeof visibleSources>[0];
  lastReviewedAt: Date | null;
  placesSeen: number;
}

/** BR2.2: the labels of the hits, in their order. */
async function label(
  trx: OrgTransaction,
  principal: Principal,
  hits: Hit[],
  itemUrl: ItemUrl,
  now: Date,
): Promise<SearchResult[]> {
  if (hits.length === 0) return [];
  const ids = hits.map((h) => h.itemId);
  const { rows } = await sql<{ itemId: string; reviewPeriodDays: number; pending: boolean }>`
    SELECT i.item_id AS "itemId", v.review_period_days AS "reviewPeriodDays",
           EXISTS (SELECT 1 FROM proposals p
                    WHERE p.item_id = i.item_id AND p.kind <> 'create'
                      AND p.status IN ('open', 'changes-requested', 'out-of-date')) AS pending
      FROM items i JOIN item_versions v ON v.version_id = i.current_version_id
     WHERE i.item_id = ANY(${ids}::uuid[])
  `.execute(trx);
  const labels = new Map(rows.map((r) => [r.itemId, r]));
  const names = await displayNames(
    trx,
    hits.flatMap((h) => h.owners.map((o) => o.ref_id)),
  );
  const policy =
    (
      await trx
        .selectFrom('organisation_settings')
        .select('sensitive_content_policy')
        .executeTakeFirst()
    )?.sensitive_content_policy ?? 'keep-raw-admin-only';
  return hits.map((h) => {
    const l = labels.get(h.itemId);
    return {
      itemId: h.itemId,
      type: h.type,
      title: h.title,
      owners: h.owners.map((o) => ({ ...o, name: names.get(o.ref_id) ?? null })),
      sources: visibleSources(h.sources, principal.role, policy),
      freshness: freshnessOf(h.lastReviewedAt, l?.reviewPeriodDays ?? 0, now),
      lastReviewedAt: h.lastReviewedAt,
      pendingChange: l?.pending ?? false,
      url: itemUrl(h.itemId),
      placesSeen: h.placesSeen,
    };
  });
}

/** Up to 50 hits from U3, the readable ones, the first `take`, labelled. */
async function labelledSearch(
  ctx: QueryContext,
  principal: Principal,
  words: string,
  o: { type?: string; limit: number; take: number },
  itemUrl: ItemUrl,
): Promise<SearchResult[]> {
  return ctx.metrics.timed('search', () =>
    withOrganisation(
      ctx.db,
      principal.organisationId,
      async (trx) => {
        const hits = await KnowledgeGraphReader.search(trx, words, {
          ...(o.type ? { type: o.type } : {}),
          limit: o.limit,
        });
        return label(
          trx,
          principal,
          readable(principal, hits).slice(0, o.take),
          itemUrl,
          ctx.now(),
        );
      },
      { readOnly: true },
    ),
  );
}

/**
 * BR2.1, Q4: the light model's search words for a question, or the question's own words when the
 * model is unavailable, gives invalid output, is slower than 1.5 seconds or the request is out of time.
 */
async function searchWords(
  ctx: QueryContext,
  organisationId: string,
  question: string,
  deadline: Deadline,
): Promise<string> {
  const timeoutMs = deadline.budget(BUDGETS.searchTerms);
  if (timeoutMs === 0) return question;
  const r = await ctx.metrics.timed('search-terms', () =>
    ctx.gateway.forOrganisation(organisationId).complete({
      task: 'search-terms',
      prompt: searchTermsPrompt(question),
      outputSchema: searchTermsOutput,
      timeoutMs,
      pool: 'ask',
    }),
  );
  return r.status === 'ok' && r.output.words.trim() !== '' ? r.output.words : question;
}

export function createSearch(ctx: QueryContext) {
  return {
    /** WF1: the typed words, no model call. */
    async search(principal: Principal, input: unknown, itemUrl: ItemUrl) {
      const q = parseInput(searchInput, input);
      const limit = q.limit ?? QUERY_LIMITS.searchMax;
      return {
        results: await labelledSearch(
          ctx,
          principal,
          q.q,
          { ...(q.type ? { type: q.type } : {}), limit, take: limit },
          itemUrl,
        ),
      };
    },
    /** WF2 steps 2 and 3: the first 8 readable results for a question (BR3.2). */
    async forQuestion(
      principal: Principal,
      question: string,
      itemUrl: ItemUrl,
      deadline: Deadline,
    ) {
      const words = await searchWords(ctx, principal.organisationId, question, deadline);
      return labelledSearch(
        ctx,
        principal,
        words,
        { limit: QUERY_LIMITS.searchMax, take: QUERY_LIMITS.answerItems },
        itemUrl,
      );
    },
  };
}

export type Search = ReturnType<typeof createSearch>;

/**
 * The knowledge query service routes, MCP and the expiry job use: one object built from its
 * dependencies. The organisation always comes from the principal or the job, never from input.
 */
import { Registry } from 'prom-client';
import type { AiGateway } from '../ai-gateway/index.ts';
import type { Db } from '../db/pool.ts';
import type { Assessment, AssessmentRequest } from '../impact-assessment/index.ts';
import { createAnswerer } from './answer.ts';
import { createConversations } from './conversation.ts';
import { createLifeSummaries } from './life-summary.ts';
import { createQueryMetrics } from './metrics.ts';
import { createAskSettings } from './settings.ts';
import { createSearch, type QueryContext } from './search.ts';

export interface KnowledgeQueryDeps {
  db: Db;
  gateway: AiGateway;
  /** U5's `assess`, given the time left of the request as its deadline (performance design). */
  assess: (request: AssessmentRequest, deadlineMs: number) => Promise<Assessment>;
  registry?: Registry;
  log?: (line: Record<string, unknown>) => void;
  /** The clock for freshness, retention and timestamps (tests pass their own). */
  now?: () => Date;
  /** The request deadline; 28 seconds when left out (performance design). */
  deadlineMs?: number;
}

export function createKnowledgeQuery(deps: KnowledgeQueryDeps) {
  const ctx: QueryContext = {
    db: deps.db,
    gateway: deps.gateway,
    metrics: createQueryMetrics(deps.registry ?? new Registry()),
    log: deps.log ?? (() => undefined),
    now: deps.now ?? (() => new Date()),
  };
  const search = createSearch(ctx);
  return {
    metrics: ctx.metrics,
    search: search.search,
    forQuestion: search.forQuestion,
    answer: createAnswerer(ctx, search, deps.deadlineMs),
    lifeSummary: createLifeSummaries(ctx, deps.deadlineMs),
    ...createAskSettings(ctx),
    ...createConversations(ctx, search, {
      assess: deps.assess,
      ...(deps.deadlineMs !== undefined ? { deadlineMs: deps.deadlineMs } : {}),
    }),
  };
}

export type KnowledgeQuery = ReturnType<typeof createKnowledgeQuery>;

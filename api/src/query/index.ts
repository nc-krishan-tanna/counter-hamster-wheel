/**
 * KnowledgeQuery (U14, contracts C1 `query`, C2, C3 and C7 consumers): labelled search, AI answers
 * with checked citations, web Ask conversations, AI life summaries, Ask settings and the daily
 * conversation expiry. Other modules import only from this file.
 */
export { createKnowledgeQuery, type KnowledgeQuery, type KnowledgeQueryDeps } from './service.ts';
export { CONVERSATION_EXPIRE, createConversationExpiry } from './expire.ts';
export { startConversationExpiryTimer } from './start-timer.ts';
export { registerQueryRoutes } from './routes.ts';
export type {
  Answer,
  Citation,
  Conversation,
  ConversationMessage,
  LifeSummary,
  SearchResult,
  SummaryEntry,
} from './types.ts';

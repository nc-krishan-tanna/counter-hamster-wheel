/**
 * The U14 store (entities.md Conversation, ConversationMessage, AskSettings, LifeSummary; BR5.2,
 * BR6.1, BR6.2, BR7.4; NFR6.2, NFR14.1). Every statement runs in the caller's `withOrganisation`
 * transaction, so row-level security keeps it to that organisation; values are always parameters.
 * The clock is passed in, never read here. A conversation's expiry is worked out in each query from
 * the organisation's retention days, so a changed setting applies at once (Q3).
 */
import { sql } from 'kysely';
import type { OrgTransaction } from '../db/with-organisation.ts';
import type { Assessment } from '../impact-assessment/index.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';
import { decodeKeyset, dropAt, encodeKeyset, pageOf } from '../repo/page.ts';
import {
  QUERY_LIMITS,
  type Citation,
  type Conversation,
  type ConversationMessage,
  type GapOffer,
  type MessageKind,
  type ProposedDraft,
  type SearchResult,
  type SummaryEntry,
} from './types.ts';

/** The organisation's retention days, or the default when no row is saved (BR6.2). */
const retentionDays = sql<number>`coalesce((SELECT conversation_retention_days FROM ask_settings), ${QUERY_LIMITS.retentionDefault})`;
const expiresAt = sql<Date>`last_message_at + ${retentionDays} * interval '1 day'`;

const conversationColumns = [
  'conversation_id as conversationId',
  'title',
  'created_at as createdAt',
  'last_message_at as lastMessageAt',
  expiresAt.as('expiresAt'),
] as const;

export async function insertConversation(
  trx: OrgTransaction,
  c: { userId: string; title: string | null; now: Date },
): Promise<Conversation> {
  const { conversationId } = await trx
    .insertInto('conversations')
    .values({
      organisation_id: currentOrganisation(),
      user_id: c.userId,
      title: c.title,
      created_at: c.now,
      last_message_at: c.now,
    })
    .returning('conversation_id as conversationId')
    .executeTakeFirstOrThrow();
  const created = await openConversation(trx, conversationId, c.userId, c.now);
  if (!created) throw new Error('conversation not readable after insert');
  return created;
}

/**
 * The conversation if it is the user's and not past its expiry; nothing otherwise, for every reason
 * alike, so its existence is never revealed (BR5.2, BR6.1). `lock` serialises turns (NFR10.3).
 */
export async function openConversation(
  trx: OrgTransaction,
  conversationId: string,
  userId: string,
  now: Date,
  options: { lock?: boolean } = {},
): Promise<Conversation | undefined> {
  return trx
    .selectFrom('conversations')
    .select(conversationColumns)
    .where('conversation_id', '=', conversationId)
    .where('user_id', '=', userId)
    .where(sql<boolean>`${expiresAt} > ${now}`)
    .$if(options.lock === true, (q) => q.forUpdate())
    .executeTakeFirst();
}

/** The user's live conversations, newest first, keyset-paged. */
export async function listConversations(
  trx: OrgTransaction,
  userId: string,
  now: Date,
  o: { limit?: number; cursor?: string },
): Promise<{ conversations: Conversation[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(o.limit ?? QUERY_LIMITS.listPage, 1), QUERY_LIMITS.listPage);
  const after = decodeKeyset(o.cursor);
  const rows = await trx
    .selectFrom('conversations')
    .select([...conversationColumns, sql<string>`last_message_at::text`.as('at')])
    .where('user_id', '=', userId)
    .where(sql<boolean>`${expiresAt} > ${now}`)
    .$if(after !== undefined, (q) =>
      q.where(
        sql<boolean>`(last_message_at, conversation_id) < (${after?.at}::timestamptz, ${after?.id}::uuid)`,
      ),
    )
    .orderBy('last_message_at', 'desc')
    .orderBy('conversation_id', 'desc')
    .limit(limit + 1)
    .execute();
  const page = pageOf(rows, limit, (last) => encodeKeyset(last.at, last.conversationId));
  return { conversations: page.items.map(dropAt), nextCursor: page.nextCursor };
}

export async function deleteConversation(trx: OrgTransaction, conversationId: string) {
  await trx.deleteFrom('conversations').where('conversation_id', '=', conversationId).execute();
}

export interface NewMessage {
  author: 'person' | 'engine';
  kind: MessageKind;
  text: string;
  citations?: Citation[];
  citationsDropped?: number;
  results?: SearchResult[];
  gapOffer?: GapOffer;
  proposedChange?: ProposedDraft;
  assessment?: Assessment;
  draftId?: string;
  respondsTo?: string;
}

const messageColumns = [
  'message_id',
  'position',
  'author',
  'kind',
  'text',
  'citations',
  'citations_dropped',
  'results',
  'gap_offer',
  'proposed_change',
  'assessment',
  'draft_id',
  'responds_to',
  'created_at',
] as const;

interface MessageRow {
  message_id: string;
  position: number;
  author: 'person' | 'engine';
  kind: MessageKind;
  text: string;
  citations: unknown[] | null;
  citations_dropped: number | null;
  results: unknown[] | null;
  gap_offer: { question: string } | null;
  proposed_change: Record<string, unknown> | null;
  assessment: Record<string, unknown> | null;
  draft_id: string | null;
  responds_to: string | null;
  created_at: Date;
}

const toMessage = (r: MessageRow): ConversationMessage => ({
  messageId: r.message_id,
  position: r.position,
  author: r.author,
  kind: r.kind,
  text: r.text,
  ...(r.citations ? { citations: r.citations as Citation[] } : {}),
  ...(r.citations_dropped !== null ? { citationsDropped: r.citations_dropped } : {}),
  ...(r.results ? { results: r.results as SearchResult[] } : {}),
  ...(r.gap_offer ? { gapOffer: r.gap_offer } : {}),
  ...(r.proposed_change ? { proposedChange: r.proposed_change as unknown as ProposedDraft } : {}),
  // JSON keeps dates as text; U5's result has one.
  ...(r.assessment
    ? {
        assessment: {
          ...(r.assessment as unknown as Assessment),
          assessedAt: new Date(r.assessment.assessedAt as string),
        },
      }
    : {}),
  ...(r.draft_id ? { draftId: r.draft_id } : {}),
  ...(r.responds_to ? { respondsTo: r.responds_to } : {}),
  createdAt: r.created_at,
});

const json = (v: unknown) => (v === undefined ? null : JSON.stringify(v));

/**
 * Adds messages after the last one and moves `lastMessageAt`. The caller holds the conversation's
 * row lock (`openConversation` with `lock`), so positions never race.
 */
export async function appendMessages(
  trx: OrgTransaction,
  conversationId: string,
  messages: NewMessage[],
  now: Date,
): Promise<ConversationMessage[]> {
  const { last } = await trx
    .selectFrom('conversation_messages')
    .select(sql<number>`coalesce(max(position), 0)::int`.as('last'))
    .where('conversation_id', '=', conversationId)
    .executeTakeFirstOrThrow();
  const rows = await trx
    .insertInto('conversation_messages')
    .values(
      messages.map((m, i) => ({
        conversation_id: conversationId,
        organisation_id: currentOrganisation(),
        position: last + i + 1,
        author: m.author,
        kind: m.kind,
        text: m.text,
        citations: json(m.citations),
        citations_dropped: m.citationsDropped ?? null,
        results: json(m.results),
        gap_offer: json(m.gapOffer),
        proposed_change: json(m.proposedChange),
        assessment: json(m.assessment),
        draft_id: m.draftId ?? null,
        responds_to: m.respondsTo ?? null,
        created_at: now,
      })),
    )
    .returning(messageColumns)
    .execute();
  await trx
    .updateTable('conversations')
    .set({ last_message_at: now })
    .where('conversation_id', '=', conversationId)
    .execute();
  return rows.map((r) => toMessage(r as MessageRow));
}

export async function messagesOf(
  trx: OrgTransaction,
  conversationId: string,
): Promise<ConversationMessage[]> {
  const rows = await trx
    .selectFrom('conversation_messages')
    .select(messageColumns)
    .where('conversation_id', '=', conversationId)
    .orderBy('position')
    .execute();
  return rows.map((r) => toMessage(r as MessageRow));
}

export async function countMessages(trx: OrgTransaction, conversationId: string) {
  const { n } = await trx
    .selectFrom('conversation_messages')
    .select(sql<number>`count(*)::int`.as('n'))
    .where('conversation_id', '=', conversationId)
    .executeTakeFirstOrThrow();
  return n;
}

export async function getMessage(trx: OrgTransaction, conversationId: string, messageId: string) {
  const row = await trx
    .selectFrom('conversation_messages')
    .select(messageColumns)
    .where('conversation_id', '=', conversationId)
    .where('message_id', '=', messageId)
    .executeTakeFirst();
  return row && toMessage(row as MessageRow);
}

/** BR5.4: whether the impact message already has its one reply. */
export async function hasReply(trx: OrgTransaction, messageId: string) {
  const row = await trx
    .selectFrom('conversation_messages')
    .select('message_id')
    .where('responds_to', '=', messageId)
    .executeTakeFirst();
  return row !== undefined;
}

// ---------- AskSettings (BR6.2) ----------

export async function getAskSettings(trx: OrgTransaction) {
  const row = await trx
    .selectFrom('ask_settings')
    .select([
      'conversation_retention_days as conversationRetentionDays',
      'updated_by as updatedBy',
      'updated_at as updatedAt',
    ])
    .executeTakeFirst();
  return (
    row ?? {
      conversationRetentionDays: QUERY_LIMITS.retentionDefault as number,
      updatedBy: null,
      updatedAt: null,
    }
  );
}

export async function saveAskSettings(
  trx: OrgTransaction,
  s: { days: number; userId: string; now: Date },
) {
  await trx
    .insertInto('ask_settings')
    .values({
      organisation_id: currentOrganisation(),
      conversation_retention_days: s.days,
      updated_by: s.userId,
      updated_at: s.now,
    })
    .onConflict((oc) =>
      oc.column('organisation_id').doUpdateSet({
        conversation_retention_days: s.days,
        updated_by: s.userId,
        updated_at: s.now,
      }),
    )
    .execute();
}

// ---------- LifeSummary (BR7.4) ----------

export interface StoredSummary {
  itemId: string;
  historyMark: string;
  overview: string;
  entries: SummaryEntry[];
  generatedAt: Date;
}

export async function getLifeSummary(
  trx: OrgTransaction,
  itemId: string,
): Promise<StoredSummary | undefined> {
  const row = await trx
    .selectFrom('life_summaries')
    .select([
      'item_id as itemId',
      'history_mark as historyMark',
      'overview',
      'entries',
      'generated_at as generatedAt',
    ])
    .where('item_id', '=', itemId)
    .executeTakeFirst();
  return (
    row && {
      ...row,
      entries: (row.entries as SummaryEntry[]).map((e) => ({ ...e, at: new Date(e.at) })),
    }
  );
}

/** One summary per item: a newer one replaces the older (BR7.4). */
export async function saveLifeSummary(trx: OrgTransaction, s: StoredSummary) {
  const values = {
    history_mark: s.historyMark,
    overview: s.overview,
    entries: JSON.stringify(s.entries),
    generated_at: s.generatedAt,
  };
  await trx
    .insertInto('life_summaries')
    .values({ organisation_id: currentOrganisation(), item_id: s.itemId, ...values })
    .onConflict((oc) => oc.columns(['organisation_id', 'item_id']).doUpdateSet(values))
    .execute();
}

// ---------- Expiry (BR6.1) ----------

/**
 * One batch of this organisation's conversations past their expiry, each with the drafts its
 * `draft-ready` messages name.
 */
export async function expiredConversations(
  trx: OrgTransaction,
  now: Date,
  limit: number = QUERY_LIMITS.expiryBatch,
): Promise<{ conversationId: string; draftIds: string[] }[]> {
  const rows = await trx
    .selectFrom('conversations as c')
    .select([
      'c.conversation_id as conversationId',
      (eb) =>
        eb
          .selectFrom('conversation_messages as m')
          .select(sql<string[]>`coalesce(array_agg(m.draft_id), '{}')`.as('d'))
          .whereRef('m.conversation_id', '=', 'c.conversation_id')
          .where('m.kind', '=', 'draft-ready')
          .where('m.draft_id', 'is not', null)
          .as('draftIds'),
    ])
    .where(sql<boolean>`${expiresAt} <= ${now}`)
    .orderBy('c.last_message_at')
    .limit(limit)
    .execute();
  return rows.map((r) => ({ conversationId: r.conversationId, draftIds: r.draftIds ?? [] }));
}

/** Deletes the conversations (their messages go with them); the number deleted. */
export async function deleteConversations(trx: OrgTransaction, conversationIds: string[]) {
  if (conversationIds.length === 0) return 0;
  const r = await trx
    .deleteFrom('conversations')
    .where('conversation_id', 'in', conversationIds)
    .executeTakeFirst();
  return Number(r.numDeletedRows);
}

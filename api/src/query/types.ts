/**
 * C1 `query` shapes (U14 entities.md: SearchResult, Citation, Answer, SummaryEntry, Conversation,
 * ConversationMessage) and the limits of the rules and the security design (BR2.3, BR3.1, BR3.2,
 * BR5.6, BR6.2, BR7.1).
 */
import type { OwnerRef, Source } from '@ce/db/schema';
import type { Assessment } from '../impact-assessment/index.ts';

/** An owner with its display name; the `ref_id` spelling of U1's search result is kept (C1 additive). */
export interface NamedOwner extends OwnerRef {
  name: string | null;
}

export type Freshness = 'fresh' | 'stale';

/** BR2.2: one search hit with its labels. */
export interface SearchResult {
  itemId: string;
  type: string;
  title: string;
  owners: NamedOwner[];
  sources: Source[] | { kind: string; title: string; restricted: true }[];
  freshness: Freshness;
  lastReviewedAt: Date | null;
  pendingChange: boolean;
  url: string;
  /** U9 BR7.1: places the item was seen in connected sources. */
  placesSeen: number;
}

/** BR3.3: an item an answer or impact rests on; the shape U17 uses, with its additive labels. */
export interface Citation extends Omit<SearchResult, 'type' | 'placesSeen'> {
  status: 'approved';
  usedVersion: 'approved';
}

export interface GapOffer {
  question: string;
}

export type AnswerStatus = 'answered' | 'no-match' | 'unavailable';

export interface Answer {
  status: AnswerStatus;
  answer?: string;
  aiGenerated: boolean;
  citations: Citation[];
  citationsDropped: number;
  results: SearchResult[];
  gapOffer?: GapOffer;
}

export const MESSAGE_KINDS = [
  'question',
  'change-description',
  'answer',
  'no-match',
  'unavailable',
  'impact',
  'draft-ready',
  'not-allowed',
  'draft-declined',
] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

/**
 * The draft input the AI works out from a described change (WF4 step 3): U6's draft fields, with
 * the item's text fields only (a draft names one item).
 */
export interface ProposedDraft {
  kind: 'create' | 'change';
  itemId?: string;
  changes: { type?: string; title?: string; content?: string; why?: string };
  reason: string;
}

export interface Conversation {
  conversationId: string;
  title: string | null;
  createdAt: Date;
  lastMessageAt: Date;
  expiresAt: Date;
}

export interface ConversationMessage {
  messageId: string;
  position: number;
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
  createdAt: Date;
}

export type SummaryKind = 'created' | 'changed' | 'confirmed' | 'archived' | 'owners-changed';

export interface SummaryEntry {
  versionNumber: number | null;
  kind: SummaryKind;
  text: string;
  approvedBy: { refId: string; name: string | null }[];
  at: Date;
  flags: string[];
}

export type LifeSummary =
  | {
      status: 'ok';
      overview: string;
      entries: SummaryEntry[];
      aiGenerated: true;
      generatedAt: Date;
    }
  | { status: 'unavailable'; aiGenerated: false };

/** Rules and security design limits. */
export const QUERY_LIMITS = {
  searchText: 500,
  searchMax: 50,
  question: 2_000,
  /** BR3.2: the answer is written from the first 8 readable results. */
  answerItems: 8,
  answerItemContent: 4_000,
  /** The answer is stored as a conversation message, whose text is at most 2,000 characters. */
  answerText: 2_000,
  title: 120,
  messages: 200,
  /** BR5.3: the conversation context sent with a classify or answer call. */
  context: 10,
  draftChanges: 20,
  retentionDefault: 7,
  retentionMin: 1,
  retentionMax: 90,
  /** BR7.1: entries summarised one by one; older ones are folded into the overview. */
  summaryEntries: 100,
  overview: 1_500,
  entryText: 300,
  expiryBatch: 200,
  listPage: 50,
} as const;

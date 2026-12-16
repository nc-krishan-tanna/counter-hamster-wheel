/**
 * U9 decision rules (rules.md): pure functions, shared by api's routes and the worker's handler.
 */
import type { ProposalStatus, StatementConfidence, StatementOutcome } from '@ce/db/schema';

export const EXCERPT_MAX = 1000;
export const MAX_LINKS = 5;
export const BOOST_CAP = 1.3;
export const RE_RAISE_AFTER = 2;
const WAITING: readonly ProposalStatus[] = ['open', 'changes-requested', 'out-of-date'];

export const isWaiting = (status: ProposalStatus) => WAITING.includes(status);

/** BR3.1, BR6.6: high raises, medium raises marked unsure, low is dropped. */
export function confidenceRule(confidence: StatementConfidence) {
  return { raise: confidence !== 'low', unsure: confidence === 'medium' };
}

/** BR6.2: the passage trimmed and cut to 1,000 characters at a word boundary. */
export function cutExcerpt(text: string, max = EXCERPT_MAX) {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const head = trimmed.slice(0, max);
  const space = head.search(/\s\S*$/);
  return space > 0 ? head.slice(0, space).trimEnd() : head;
}

/** BR6.3: one proposal per statement per version. */
export const idempotencyKey = (sourceDocumentId: string, contentHash: string, fp: string) =>
  `${sourceDocumentId}:${contentHash}:${fp}`;

/** BR7.2: the text-match score multiplier, capped so strength only breaks near-ties. */
export const strengthBoost = (placesSeen: number) =>
  Math.min(BOOST_CAP, 1 + 0.1 * Math.log(1 + Math.max(0, placesSeen)));

/** BR5.3: a rejected change is raised again at this many distinct after-rejection sources. */
export const reRaiseDue = (afterRejectionSources: number) =>
  afterRejectionSources >= RE_RAISE_AFTER;

export interface SameCandidate {
  proposalId: string;
  status: ProposalStatus;
  updatedAt: Date;
}

/**
 * BR4.2: of the nearby proposals the model said make the same change, a waiting one wins; a
 * rejected one counts only when none waits, the most recently rejected first.
 */
export function pickSame(matches: readonly SameCandidate[]): string | undefined {
  const waiting = matches.find((m) => isWaiting(m.status));
  if (waiting) return waiting.proposalId;
  return [...matches]
    .filter((m) => m.status === 'rejected')
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0]?.proposalId;
}

export interface FingerprintHit {
  outcome: StatementOutcome;
  targetItemId: string | null;
  proposalId: string | null;
  proposalStatus: ProposalStatus | null;
  proposalItemId?: string | null;
}

export type ExactMatch =
  { kind: 'item'; itemId: string } | { kind: 'proposal'; proposalId: string };

/**
 * PD3: what an earlier statement with the same fingerprint already settled. An item it sighted,
 * or a proposal still waiting (first), rejected (else), or approved (its item). A withdrawn
 * proposal settles nothing.
 */
export function exactMatch(hits: readonly FingerprintHit[]): ExactMatch | undefined {
  const waiting = hits.find((h) => h.proposalId && h.proposalStatus && isWaiting(h.proposalStatus));
  if (waiting?.proposalId) return { kind: 'proposal', proposalId: waiting.proposalId };
  const approved = hits.find((h) => h.proposalStatus === 'approved' && h.proposalItemId);
  if (approved?.proposalItemId) return { kind: 'item', itemId: approved.proposalItemId };
  const item = hits.find((h) => h.outcome === 'sighted-item' && h.targetItemId);
  if (item?.targetItemId) return { kind: 'item', itemId: item.targetItemId };
  const rejected = hits.find((h) => h.proposalId && h.proposalStatus === 'rejected');
  if (rejected?.proposalId) return { kind: 'proposal', proposalId: rejected.proposalId };
  return undefined;
}

export interface Member {
  userId: string;
  email: string;
  emailVerified: boolean;
  active: boolean;
}

/** BR6.5: the author when they match an active member's verified email; else no one (the pool). */
export function ownerFor(author: string | null, members: readonly Member[]): string | undefined {
  const wanted = author?.trim().toLowerCase();
  if (!wanted) return undefined;
  return members.find((m) => m.active && m.emailVerified && m.email.toLowerCase() === wanted)
    ?.userId;
}

/**
 * Contradiction candidates (BR2.1, BR2.5, NFR5.3): the directly affected items, the items one
 * link further and up to 20 approved items found by search, never the changed items; at most 50
 * in that order, each sent as id, type, title and the first 2,000 characters of content only.
 */
import type { OrgTransaction } from '../db/with-organisation.ts';
import { KnowledgeGraphReader, SEARCH_MAX_RESULTS } from '../knowledge-graph/index.ts';
import { isItemId, readActiveItems, type BlastRadius, type ReadItem } from './blast-radius.ts';
import { LIMITS, type ProposedChange } from './types.ts';

export interface Candidate {
  itemId: string;
  type: string;
  title: string;
  content: string;
}

export interface CandidateSet {
  candidates: Candidate[];
  /** Candidates beyond the cap of 50, not sent to the model (BR2.5). */
  leftOut: number;
}

/** The longest word list sent to search; more words only slow the query down. */
const MAX_SEARCH_WORDS = 60;

/** BR2.1: the title plus the first 500 characters of content, cut to 500; none without text. */
export function searchTextOf(change: ProposedChange): string | undefined {
  const text = [change.title ?? '', (change.content ?? '').slice(0, LIMITS.searchText)]
    .join(' ')
    .trim()
    .slice(0, LIMITS.searchText);
  return text.length > 0 ? text : undefined;
}

/**
 * U3 search ANDs every word of its query, so a whole title and content would match almost
 * nothing. The words are joined with `or` instead, and U3's ranking puts the items sharing most
 * words first. Only letters and digits are kept, so no search operator reaches the query.
 */
export function searchQuery(text: string): string {
  const words = [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])]
    .filter((w) => w !== 'or')
    .slice(0, MAX_SEARCH_WORDS);
  return words.join(' or ');
}

const asCandidate = (item: ReadItem): Candidate => ({
  itemId: item.itemId,
  type: item.type,
  title: item.title,
  content: item.content.slice(0, LIMITS.candidateContent),
});

/** Search hits for every change with text, its own type first, until 20 in all. */
async function searchIds(
  trx: OrgTransaction,
  changes: ProposedChange[],
  excluded: Set<string>,
  check: () => void,
): Promise<string[]> {
  const found: string[] = [];
  for (const change of changes) {
    const text = searchTextOf(change);
    const query = text && searchQuery(text);
    if (!query) continue;
    for (const type of [change.typeKey, undefined]) {
      const remaining = LIMITS.searchResults - found.length;
      if (remaining <= 0) return found;
      const limit = Math.min(SEARCH_MAX_RESULTS, remaining + excluded.size);
      const hits = await KnowledgeGraphReader.search(trx, query, {
        ...(type ? { type } : {}),
        limit,
      });
      check();
      for (const hit of hits) {
        if (found.length >= LIMITS.searchResults) break;
        if (excluded.has(hit.itemId)) continue;
        excluded.add(hit.itemId);
        found.push(hit.itemId);
      }
    }
  }
  return found;
}

export async function buildCandidates(
  trx: OrgTransaction,
  changes: ProposedChange[],
  radius: BlastRadius,
  check: () => void = () => undefined,
): Promise<CandidateSet> {
  const changedIds = changes.map((c) => c.itemId).filter(isItemId);
  const excluded = new Set([...changedIds, ...radius.directlyAffected, ...radius.oneLinkFurther]);
  const fromSearch = await searchIds(trx, changes, excluded, check);
  // U3 search hits carry no content: one more read for their text.
  const byId = await readActiveItems(trx, fromSearch);
  check();
  const ordered = [
    ...[...radius.directlyAffected, ...radius.oneLinkFurther].map((id) => radius.items.get(id)),
    ...fromSearch.map((id) => byId.get(id)),
  ].filter((i): i is ReadItem => i !== undefined);
  return {
    candidates: ordered.slice(0, LIMITS.candidates).map(asCandidate),
    leftOut: Math.max(0, ordered.length - LIMITS.candidates),
  };
}

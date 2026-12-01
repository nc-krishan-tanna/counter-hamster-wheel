import type { OwnerRef, Source } from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { KnowledgeGraphReader, SEARCH_MAX_RESULTS } from '../knowledge-graph/index.ts';

export { SEARCH_MAX_RESULTS };

export interface SearchResult {
  itemId: string;
  type: string;
  title: string;
  owners: OwnerRef[];
  sources: Source[];
  lastReviewedAt: Date | null;
}

/**
 * BR4.2: approved, unarchived items only (current versions). Since U3 this is the knowledge
 * graph's ranked full-text search (NFR2.1), replacing U1's ILIKE scan.
 */
export async function searchItems(
  trx: OrgTransaction,
  text: string,
  options: { type?: string; limit?: number } = {},
): Promise<SearchResult[]> {
  const hits = await KnowledgeGraphReader.search(trx, text, options);
  return hits.map(({ itemId, type, title, owners, sources, lastReviewedAt }) => ({
    itemId,
    type,
    title,
    owners,
    sources,
    lastReviewedAt,
  }));
}

/**
 * U9 BR1.2, BR8.1: which passages of a version still need reading, and how they are cut from the
 * text. U8's `excerptIndex` gives each passage's offsets and hash.
 */
import type { PromptPassage } from './prompt.ts';

export interface IndexEntry {
  start: number;
  end: number;
  hash: string;
}

/** A passage to read, with its position in the excerpt index. */
export interface Passage extends IndexEntry {
  position: number;
}

/** BR1.2: passages whose hash is not read yet, once each, in document order. */
export function unreadPassages(index: readonly IndexEntry[], read: readonly string[]): Passage[] {
  const seen = new Set(read);
  const out: Passage[] = [];
  index.forEach((e, position) => {
    if (seen.has(e.hash)) return;
    seen.add(e.hash);
    out.push({ ...e, position });
  });
  return out;
}

/** BR8.1: batches of at most `size`. */
export function batchesOf<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** BR1.2: each passage with up to one neighbouring passage either side, as context only. */
export function withContext(
  text: string,
  index: readonly IndexEntry[],
  batch: readonly Passage[],
): PromptPassage[] {
  const cut = (e: IndexEntry | undefined) => (e ? text.slice(e.start, e.end) : '');
  return batch.map((p, i) => ({
    index: i,
    text: cut(p),
    before: cut(index[p.position - 1]),
    after: cut(index[p.position + 1]),
  }));
}

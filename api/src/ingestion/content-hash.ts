/**
 * BR3.6: the normalised text, its SHA-256 and its paragraph index. A new version is stored only
 * when this hash changes, so formatting noise never publishes `content.changed`. Shared with the
 * worker (`@ce/api/ingestion/content-hash`), which hashes before asking api what to store.
 */
import { createHash } from 'node:crypto';
import type { ExcerptEntry } from '@ce/db/schema';

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * Unicode NFC, line endings to LF, trailing spaces removed per line, runs of three or more blank
 * lines to two, and no trailing blank lines at the end.
 */
export function normaliseText(text: string): string {
  return text
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+$/gm, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .replace(/\n+$/, '');
}

/** One entry per paragraph (text between blank lines): UTF-16 offsets into the normalised text. */
export function paragraphIndex(normalised: string): ExcerptEntry[] {
  const out: ExcerptEntry[] = [];
  const re = /[^\n]+(?:\n[^\n]+)*/g;
  for (let m = re.exec(normalised); m; m = re.exec(normalised)) {
    const lead = m[0].length - m[0].trimStart().length;
    const body = m[0].trim();
    if (!body) continue;
    const start = m.index + lead;
    out.push({ start, end: start + body.length, hash: sha256(body) });
  }
  return out;
}

export interface HashedText {
  text: string;
  hash: string;
  /** Characters (UTF-16 code units) of the normalised text. */
  length: number;
  index: ExcerptEntry[];
}

/** Null when nothing is left after normalising (BR3.8 `empty`). */
export function hashText(raw: string): HashedText | null {
  const text = normaliseText(raw);
  if (!text.trim()) return null;
  return { text, hash: sha256(text), length: text.length, index: paragraphIndex(text) };
}

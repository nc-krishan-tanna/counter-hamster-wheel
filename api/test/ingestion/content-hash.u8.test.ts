import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashText, normaliseText, paragraphIndex } from '../../src/ingestion/content-hash.ts';

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/** BR3.6: normalise, hash, and index paragraphs, so only a real content change makes a version. */
describe('content hash', () => {
  it('gives one hash for CRLF and LF, NFC and NFD, trailing spaces, and three blank lines against two', () => {
    // Two blank lines between the paragraphs.
    const base = 'Café rules\n\n\nRefunds need approval.';
    const same = [
      'Café rules\r\n\r\n\r\nRefunds need approval.',
      'Café rules\n\n\nRefunds need approval.',
      'Café rules   \n\t\n \nRefunds need approval.  ',
      // Three blank lines, and four, become two.
      'Café rules\n\n\n\nRefunds need approval.',
      'Café rules\r\n\n\n\n\r\nRefunds need approval.\n',
    ];
    for (const text of same) expect(hashText(text)?.hash).toBe(hashText(base)?.hash);
    expect(hashText(base)?.hash).toBe(sha(normaliseText(base)));
  });

  it('keeps one blank line and two blank lines apart (only runs of three or more collapse)', () => {
    expect(normaliseText('a\n\nb')).toBe('a\n\nb');
    expect(normaliseText('a\n\n\nb')).toBe('a\n\n\nb');
    expect(normaliseText('a\n\n\n\n\n\nb')).toBe('a\n\n\nb');
  });

  it('gives different hashes for different words', () => {
    expect(hashText('Refunds need approval.')?.hash).not.toBe(
      hashText('Refunds need review.')?.hash,
    );
  });

  it('indexes paragraphs with correct offsets and hashes, including emoji and right-to-left text', () => {
    const text = 'First 🙂 paragraph.\n\nשלום עולם\n\n\nThird.';
    const normal = normaliseText(text);
    const index = paragraphIndex(normal);
    expect(index).toHaveLength(3);
    for (const p of index) {
      const slice = normal.slice(p.start, p.end);
      expect(p.hash).toBe(sha(slice));
      expect(slice.trim()).toBe(slice);
    }
    expect(normal.slice(index[0]!.start, index[0]!.end)).toBe('First 🙂 paragraph.');
    expect(normal.slice(index[1]!.start, index[1]!.end)).toBe('שלום עולם');
    expect(normal.slice(index[2]!.start, index[2]!.end)).toBe('Third.');
  });

  it('reports text that is empty after normalising as empty', () => {
    for (const blank of ['', '   ', '\r\n\r\n', '\t\n  \n']) expect(hashText(blank)).toBeNull();
  });

  it('returns the normalised text and its length in characters with the hash', () => {
    const result = hashText('a\r\nb')!;
    expect(result.text).toBe('a\nb');
    expect(result.length).toBe(3);
    expect(result.index).toEqual(paragraphIndex('a\nb'));
  });
});

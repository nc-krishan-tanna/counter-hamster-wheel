import { describe, expect, it } from 'vitest';
import { checkDocument } from '../src/check.ts';

const PDF = 'application/pdf';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const base = {
  externalId: 'file:d:1',
  kind: 'document',
  title: 'Generated',
  sourceTimestamp: '2026-12-08T10:00:00.000Z',
};

/** U11 BR4.1, NFR6.8 (C4 change): a document may carry raw bytes U8 extracts instead of text. */
describe('raw-only documents in the contract', () => {
  it('accepts raw bytes with an extractable media type and no text', () => {
    for (const mediaType of [PDF, DOCX])
      expect(checkDocument({ ...base, raw: new Uint8Array([1]), mediaType }).ok).toBe(true);
  });

  it('refuses a document with neither text nor raw, and raw of another type without text', () => {
    expect(checkDocument(base)).toMatchObject({ ok: false, code: 'contract-violation' });
    expect(
      checkDocument({ ...base, raw: new Uint8Array([1]), mediaType: 'image/png' }),
    ).toMatchObject({ ok: false });
    expect(checkDocument({ ...base, raw: new Uint8Array([1]) })).toMatchObject({ ok: false });
  });

  it('still accepts text with or without raw', () => {
    expect(checkDocument({ ...base, text: 'x' }).ok).toBe(true);
    expect(
      checkDocument({ ...base, text: 'x', raw: new Uint8Array([1]), mediaType: 'text/plain' }).ok,
    ).toBe(true);
  });
});

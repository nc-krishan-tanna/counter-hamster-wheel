import { beforeEach, describe, expect, it } from 'vitest';
import { checkDocument } from '../../src/check.ts';
import { createGoogleConnector } from '../../src/google/index.ts';
import { clearTokenCache } from '../../src/google/token.ts';
import { MIME } from './fake-google.ts';
import { ALICE, BOB, EVE, credentials, ctxOf, world } from './helpers.ts';

const connector = createGoogleConnector();
const fetchDoc = (fake: ReturnType<typeof world>, externalId: string) =>
  connector.fetchDocument({ credentials: credentials(), externalId }, ctxOf(fake));
const refused = async (fake: ReturnType<typeof world>, externalId: string, message: string) =>
  expect(fetchDoc(fake, externalId)).rejects.toMatchObject({ code: 'not-supported', message });

/** W6 fetchDocument (BR4.1 to BR4.6, NFR4.12, NFR10.9). */
describe('fetchDocument', () => {
  beforeEach(() => clearTokenCache());

  it('reads a Google Doc as its plain-text export, as the person it was listed under', async () => {
    const fake = world();
    const doc = await fetchDoc(fake, `file:${ALICE}:doc-1`);
    expect(doc).toEqual({
      externalId: `file:${ALICE}:doc-1`,
      kind: 'document',
      title: 'Generated doc',
      url: 'https://drive.example.invalid/file/doc-1/view',
      author: 'Alice Generated',
      sourceTimestamp: '2026-12-01T09:00:00.000Z',
      text: 'Generated doc text',
    });
    expect(checkDocument(doc).ok).toBe(true);
    const exportCall = fake.requests.find((r) => r.path.endsWith('/export'))!;
    expect(exportCall.subject).toBe(ALICE);
    expect(new URL(exportCall.url).searchParams.get('mimeType')).toBe('text/plain');
  });

  it('reads a Slides deck the same way, and refuses an export Google finds too large', async () => {
    const fake = world();
    fake.file({
      id: 'deck',
      name: 'Deck',
      mimeType: MIME.slides,
      owner: ALICE,
      text: 'Slide text',
    });
    fake.file({ id: 'huge', name: 'Huge', mimeType: MIME.doc, owner: ALICE, exportTooLarge: true });
    expect(await fetchDoc(fake, `file:${ALICE}:deck`)).toMatchObject({
      kind: 'document',
      text: 'Slide text',
    });
    await refused(fake, `file:${ALICE}:huge`, 'the file is too large for Google to export');
  });

  it('reads every tab of a Sheet under its name, cells joined by tabs', async () => {
    const doc = await fetchDoc(world(), `file:${ALICE}:sheet-1`);
    expect(doc.text).toBe("## One\na\tb\nc\td\n## Two\ne\n## Th'ree");
    expect(doc.raw).toBeUndefined();
  });

  it('refuses a Sheet past 5,000,000 characters', async () => {
    const fake = world();
    const rows = Array.from({ length: 5_000 }, () => ['x'.repeat(1_001)]);
    fake.file({
      id: 'big-sheet',
      name: 'Big',
      mimeType: MIME.sheet,
      owner: ALICE,
      sheets: [
        { title: 'Big', values: rows },
        { title: 'After', values: [['y']] },
      ],
    });
    await refused(fake, `file:${ALICE}:big-sheet`, 'the spreadsheet is too large');
  });

  it('returns a text or Markdown file as text plus its raw bytes, replacing invalid UTF-8', async () => {
    const fake = world();
    fake.file({
      id: 'odd',
      name: 'odd.txt',
      mimeType: 'text/plain',
      owner: BOB,
      bytes: new Uint8Array([0x61, 0xff, 0x62]),
    });
    expect(await fetchDoc(fake, `file:${BOB}:odd`)).toMatchObject({
      kind: 'document',
      text: 'a�b',
      raw: new Uint8Array([0x61, 0xff, 0x62]),
      mediaType: 'text/plain',
    });
    const md = await fetchDoc(fake, `file:${BOB}:md-1`);
    expect(md).toMatchObject({ text: '# Generated', mediaType: 'text/markdown' });
    expect(Buffer.from(md.raw!).toString()).toBe('# Generated');
  });

  it('refuses a stored file over 25 MB without downloading it, and stops a longer stream at the limit', async () => {
    const fake = world();
    fake.file({
      id: 'big',
      name: 'big.txt',
      mimeType: 'text/plain',
      owner: BOB,
      size: 26 * 1024 * 1024,
    });
    await refused(fake, `file:${BOB}:big`, 'the file is larger than 25 MB');
    expect(fake.requests.some((r) => r.url.includes('alt=media'))).toBe(false);

    fake.file({
      id: 'liar',
      name: 'liar.txt',
      mimeType: 'text/plain',
      owner: BOB,
      size: 10,
      streamSize: 40 * 1024 * 1024,
    });
    await refused(fake, `file:${BOB}:liar`, 'the file is larger than 25 MB');
    expect(fake.streamed).toBeLessThanOrEqual(27 * 1024 * 1024);
  });

  it.each([
    ['a PDF', 'pdf-1', MIME.pdf],
    ['a Word file', 'docx-1', MIME.docx],
  ])('refuses %s naming its type', async (_, fileId, mimeType) => {
    const fake = world();
    fake.file({ id: 'docx-1', name: 'w.docx', mimeType: MIME.docx, owner: ALICE });
    await refused(fake, `file:${ALICE}:${fileId}`, `this file type is not read yet: ${mimeType}`);
  });

  it('reads a meet: id as its organiser, as a transcript', async () => {
    const fake = world();
    fake.file({
      id: 't-doc-1',
      name: 'Weekly sync transcript',
      mimeType: MIME.doc,
      owner: BOB,
      text: 'Bob: hello',
      modifiedTime: '2026-12-06T08:00:00.000Z',
    });
    const doc = await fetchDoc(fake, `meet:${BOB}:t-doc-1`);
    expect(doc).toEqual({
      externalId: `meet:${BOB}:t-doc-1`,
      kind: 'transcript',
      title: 'Weekly sync transcript',
      url: 'https://drive.example.invalid/file/t-doc-1/view',
      author: BOB,
      sourceTimestamp: '2026-12-06T08:00:00.000Z',
      text: 'Bob: hello',
    });
    expect(fake.requests.filter((r) => r.path.startsWith('/drive')).map((r) => r.subject)).toEqual([
      BOB,
      BOB,
    ]);
    await refused(fake, `meet:${BOB}:t-doc-gone`, 'the transcript document no longer exists');
  });

  it('cuts title, link and author to 500, 2,000 and 200 characters', async () => {
    const fake = world();
    fake.file({
      id: 'long',
      name: 'n'.repeat(600),
      mimeType: MIME.doc,
      owner: ALICE,
      text: 'text',
      lastModifyingUser: 'a'.repeat(300),
      webViewLink: `https://drive.example.invalid/${'l'.repeat(2_100)}`,
    });
    const doc = await fetchDoc(fake, `file:${ALICE}:long`);
    expect([doc.title.length, doc.url!.length, doc.author!.length]).toEqual([500, 2_000, 200]);
  });

  it('refuses a trashed or missing file, one whose reader left, and an id it did not make', async () => {
    const fake = world();
    fake.update('doc-1', { trashed: true });
    await refused(fake, `file:${ALICE}:doc-1`, 'the file no longer exists');
    await refused(fake, `file:${ALICE}:missing`, 'the file no longer exists');
    await refused(fake, `file:${EVE}:doc-1`, 'the file no longer exists');
    await refused(fake, 'not-an-id', 'the file no longer exists');
    expect(fake.subjects()).not.toContain(EVE);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMicrosoftConnector } from '../../src/microsoft/index.ts';
import { clearTokenCache } from '../../src/microsoft/token.ts';
import { DOWNLOAD, MIME, type FakeMicrosoft } from './fake-microsoft.ts';
import { HOUR, ago, credentials, ctxOf, useFakeClock, world } from './helpers.ts';

const connector = createMicrosoftConnector();
const fetchDoc = (fake: FakeMicrosoft, externalId: string) =>
  connector.fetchDocument({ credentials: credentials(), externalId }, ctxOf(fake));
const failure = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as Error,
  );
const bytes = (s: string) => new TextEncoder().encode(s);

/** fetchDocument for files (W7; BR4.1 to BR4.3, BR4.8, NFR12.15, NFR4.13). */
describe('fetching files', () => {
  beforeEach(() => clearTokenCache());

  it('a Word file is a raw-only document downloaded from its download URL through ctx.fetch', async () => {
    const fake = world();
    const doc = await fetchDoc(fake, 'file:d-docs:docx-1');
    expect(doc).toEqual({
      externalId: 'file:d-docs:docx-1',
      kind: 'document',
      title: 'Handbook.docx',
      url: 'https://contoso-test.sharepoint.example/d-docs/docx-1',
      author: 'Alice Generated',
      sourceTimestamp: '2026-12-01T09:00:00.000Z',
      raw: bytes('PK generated docx bytes'),
      mediaType: MIME.docx,
    });
    expect(doc).not.toHaveProperty('text');
    expect(fake.requests.at(-1)!.origin).toBe(DOWNLOAD);
  });

  it('PDF by type; PowerPoint and Excel by extension when the type is missing or octet-stream', async () => {
    const fake = world();
    fake.item({
      id: 'pptx-1',
      driveId: 'd-docs',
      name: 'deck.PPTX',
      mimeType: MIME.octet,
      bytes: bytes('p'),
    });
    fake.item({ id: 'xlsx-1', driveId: 'd-docs', name: 'sheet.xlsx', bytes: bytes('x') });
    expect(await fetchDoc(fake, 'file:d-docs:pdf-1')).toMatchObject({ mediaType: MIME.pdf });
    expect(await fetchDoc(fake, 'file:d-docs:pptx-1')).toMatchObject({ mediaType: MIME.pptx });
    expect(await fetchDoc(fake, 'file:d-docs:xlsx-1')).toMatchObject({ mediaType: MIME.xlsx });
  });

  it('text and Markdown give text (invalid UTF-8 replaced) and raw with the type', async () => {
    const fake = world();
    fake.item({
      id: 'bad-utf8',
      driveId: 'd-docs',
      name: 'bad.txt',
      mimeType: MIME.text,
      bytes: new Uint8Array([0x61, 0xff, 0x62]),
    });
    expect(await fetchDoc(fake, 'file:d-docs:txt-1')).toMatchObject({
      text: 'Generated text',
      raw: bytes('Generated text'),
      mediaType: MIME.text,
      author: 'Bob Generated',
    });
    expect(await fetchDoc(fake, 'file:d-docs:md-1')).toMatchObject({
      text: '# Generated',
      mediaType: MIME.markdown,
    });
    expect((await fetchDoc(fake, 'file:d-docs:bad-utf8')).text).toBe('a�b');
  });

  it('other types are not-supported naming the type; a folder or a package is not read', async () => {
    const fake = world();
    expect(await failure(fetchDoc(fake, 'file:d-docs:png-1'))).toMatchObject({
      code: 'not-supported',
      message: 'this file type is not read yet: image/png',
    });
    expect(await failure(fetchDoc(fake, 'file:d-docs:note-1'))).toMatchObject({
      code: 'not-supported',
    });
  });

  it('over 25 MB is refused before download; a 26 MB stream stops at the limit', async () => {
    const fake = world();
    fake.item({
      id: 'huge',
      driveId: 'd-docs',
      name: 'huge.pdf',
      mimeType: MIME.pdf,
      size: 26 * 1024 * 1024,
    });
    expect(await failure(fetchDoc(fake, 'file:d-docs:huge'))).toMatchObject({
      message: 'the file is larger than 25 MB',
    });
    expect(fake.requests.some((r) => r.origin === DOWNLOAD)).toBe(false);
    fake.item({
      id: 'liar',
      driveId: 'd-docs',
      name: 'liar.txt',
      mimeType: MIME.text,
      size: 10,
      streamSize: 26 * 1024 * 1024,
    });
    expect(await failure(fetchDoc(fake, 'file:d-docs:liar'))).toMatchObject({
      message: 'the file is larger than 25 MB',
    });
    expect(fake.streamed).toBeLessThanOrEqual(26 * 1024 * 1024);
  });

  it('a file that is gone is not-supported; an id this connector never made is refused', async () => {
    const fake = world();
    expect(await failure(fetchDoc(fake, 'file:d-docs:nope'))).toMatchObject({
      message: 'the file no longer exists',
    });
    for (const id of ['other:1', 'file:only', 'chatday:chat-plan:yesterday'])
      expect(await failure(fetchDoc(fake, id))).toMatchObject({
        code: 'not-supported',
        message: 'the document id is not one this connector made',
      });
  });

  it('title, link and author are cut at 500, 2,000 and 200 characters', async () => {
    const fake = world();
    fake.item({
      id: 'long-1',
      driveId: 'd-docs',
      name: `${'n'.repeat(600)}.txt`,
      mimeType: MIME.text,
      bytes: bytes('x'),
      lastModifiedBy: 'a'.repeat(300),
    });
    const doc = await fetchDoc(fake, 'file:d-docs:long-1');
    expect(doc.title).toHaveLength(500);
    expect(doc.author).toHaveLength(200);
  });
});

/** fetchDocument for conversations and transcripts (BR4.4 to BR4.8). */
describe('fetching conversations and transcripts', () => {
  // The fixtures are dated from now; pin the clock so the fixed 2026-12-08 day holds.
  beforeEach(() => {
    clearTokenCache();
    useFakeClock();
  });
  afterEach(() => vi.useRealTimers());

  it('a thread gives root and replies oldest first as "<author> (<time>):" blocks, without deleted replies', async () => {
    const fake = world();
    const thread = fake.threads[0]!;
    thread.replies.push(
      { id: 'm-1-r0', createdDateTime: ago(2.5 * HOUR), text: 'earlier', author: 'Dave Generated' },
      {
        id: 'm-1-gone',
        createdDateTime: ago(HOUR),
        deletedDateTime: ago(HOUR / 2),
        text: 'removed',
      },
    );
    const doc = await fetchDoc(fake, 'thread:t-eng:c-gen:m-1');
    expect(doc).toMatchObject({
      kind: 'message',
      title: 'Launch plan',
      url: 'https://teams.example/l/message/m-1',
      author: 'Alice Generated',
      // The latest change in the conversation: the reply's deletion.
      sourceTimestamp: thread.replies.at(-1)!.deletedDateTime,
    });
    expect(
      doc.text!.startsWith(
        `Alice Generated (${thread.root.createdDateTime}):\nPlan for the launch`,
      ),
    ).toBe(true);
    expect(doc.text!.indexOf('Dave Generated')).toBeLessThan(doc.text!.indexOf('Bob Generated'));
    expect(doc.text).not.toContain('removed');
  });

  it('a thread without a subject is titled "<team> / <channel>: " and the start of its text; a deleted root is gone', async () => {
    const fake = world();
    fake.thread({
      teamId: 't-eng',
      channelId: 'c-design',
      root: {
        id: 'd-1',
        createdDateTime: ago(HOUR),
        author: 'Bob Generated',
        text: 'x'.repeat(100),
      },
      replies: [],
    });
    expect((await fetchDoc(fake, 'thread:t-eng:c-design:d-1')).title).toBe(
      `Engineering / Design: ${'x'.repeat(80)}`,
    );
    fake.threads[0]!.root.deletedDateTime = ago(1000);
    expect(await failure(fetchDoc(fake, 'thread:t-eng:c-gen:m-1'))).toMatchObject({
      message: 'the conversation no longer exists',
    });
  });

  it("a chat day gives that UTC day's messages; none left is not-supported; a chat that is not a group chat is refused", async () => {
    const fake = world();
    const chat = fake.chats.get('chat-plan')!;
    chat.messages.push(
      {
        id: 'cm-0',
        createdDateTime: '2026-12-08T01:00:00.000Z',
        author: 'Bob Generated',
        text: 'first',
      },
      { id: 'cm-prev', createdDateTime: '2026-12-07T23:59:00.000Z', text: 'previous day' },
      {
        id: 'cm-sys',
        createdDateTime: '2026-12-08T02:00:00.000Z',
        text: 'added',
        messageType: 'systemEventMessage',
      },
    );
    const doc = await fetchDoc(fake, 'chatday:chat-plan:2026-12-08');
    expect(doc).toMatchObject({
      kind: 'message',
      title: 'Group chat: Planning 2026-12-08',
      url: 'https://teams.example/l/chat/chat-plan',
      author: 'Bob Generated',
    });
    expect(doc.text).toMatch(
      /^Bob Generated \(2026-12-08T01:00:00.000Z\):\nfirst\n\nAlice Generated/,
    );
    expect(doc.text).not.toContain('previous day');
    expect(doc.text).not.toContain('added');
    expect(await failure(fetchDoc(fake, 'chatday:chat-plan:2026-11-01'))).toMatchObject({
      message: 'the chat day has no messages',
    });
    expect(await failure(fetchDoc(fake, 'chatday:chat-11:2026-12-08'))).toMatchObject({
      code: 'not-supported',
    });
    expect(fake.requests.some((r) => r.path.includes('chat-11/messages'))).toBe(false);
  });

  it('a transcript gives "<speaker>: <words>" lines with title, link, author and time', async () => {
    const fake = world();
    const doc = await fetchDoc(fake, 'meet:u-alice:meet-1:tr-1');
    expect(doc).toEqual({
      externalId: 'meet:u-alice:meet-1:tr-1',
      kind: 'transcript',
      title: 'Weekly review',
      url: 'https://teams.example/l/meetup-join/meet-1',
      author: 'Alice Generated',
      sourceTimestamp: fake.meetings[0]!.transcripts[0]!.createdDateTime,
      text: 'Alice Generated: Hello everyone. Shall we start?\nBob Generated: Yes.',
    });
  });

  it('SpeakerAttributionNotAllowed retries once with the plain transcript type; no subject gives "Teams meeting <date>"; a deleted transcript is gone', async () => {
    const fake = world();
    fake.speakerAttributionOff = true;
    delete fake.meetings[0]!.subject;
    const doc = await fetchDoc(fake, 'meet:u-alice:meet-1:tr-1');
    expect(doc.text).toBe(
      'Alice Generated: Hello everyone.\nAlice Generated: Shall we start?\nBob Generated: Yes.',
    );
    expect(doc.title).toBe(`Teams meeting ${fake.meetings[0]!.startDateTime.slice(0, 10)}`);
    const contentCalls = fake.graphRequests().filter((r) => r.path.endsWith('/content'));
    expect(contentCalls).toHaveLength(2);
    expect(await failure(fetchDoc(fake, 'meet:u-alice:meet-1:tr-gone'))).toMatchObject({
      message: 'the transcript no longer exists',
    });
  });

  it('a thread past 5,000,000 characters is refused without building the rest', async () => {
    const fake = world();
    fake.threads[0]!.replies.push(
      ...Array.from({ length: 6 }, (_, n) => ({
        id: `big-${n}`,
        createdDateTime: ago(HOUR - n),
        text: 'x'.repeat(900_000),
      })),
    );
    expect(await failure(fetchDoc(fake, 'thread:t-eng:c-gen:m-1'))).toMatchObject({
      code: 'not-supported',
      message: 'the document is longer than 5,000,000 characters',
    });
  });
});

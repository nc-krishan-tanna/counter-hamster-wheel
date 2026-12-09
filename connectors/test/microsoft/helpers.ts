/**
 * Shared test helpers for U11: a client secret generated at test start (nothing secret is
 * committed), credentials around it, a call context over the fake Microsoft, a fake clock, scope
 * builders, and a made-up tenant (`contoso-test`) most tests start from.
 */
import { randomBytes } from 'node:crypto';
import { vi } from 'vitest';
import type { CallContext, ScopeSelection } from '../../src/contract.ts';
import { CLIENT, FakeMicrosoft, MIME, TENANT } from './fake-microsoft.ts';

export const SECRET_MARKER = 'U11-SECRET-MARKER';
export const CONTENT_MARKER = 'U11-MARKER-DO-NOT-LEAK';
export const NOW = new Date('2026-12-08T10:00:00.000Z');
/** Generated per test run: the marker plus random bytes. */
export const SECRET = `${SECRET_MARKER}-${randomBytes(18).toString('base64url')}`;

export const credentials = (
  o: { tenantId?: string; clientId?: string; clientSecret?: string } = {},
) => ({
  tenantId: o.tenantId ?? TENANT,
  clientId: o.clientId ?? CLIENT,
  clientSecret: o.clientSecret ?? SECRET,
});

export const ctxOf = (fake: FakeMicrosoft, signal = new AbortController().signal): CallContext => ({
  fetch: fake.fetch,
  signal,
});

/** Only `Date` is faked, so promises and streams run as usual. */
export function useFakeClock(now = NOW) {
  vi.useFakeTimers({ toFake: ['Date'], now });
}
export const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
export const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

const scope = (scopeId: string, kind: ScopeSelection['kind']): ScopeSelection => ({
  scopeId,
  kind,
  label: scopeId.slice(0, 200),
});
export const siteScope = (id: string) => scope(`site:${id}`, 'folder');
export const libraryScope = (driveId: string) => scope(`library:${driveId}`, 'folder');
export const onedriveScope = (driveId: string) => scope(`onedrive:${driveId}`, 'folder');
export const folderScope = (driveId: string, itemId: string) =>
  scope(`folder:${driveId}:${itemId}`, 'folder');
export const channelScope = (teamId: string, channelId: string) =>
  scope(`channel:${teamId}:${channelId}`, 'channel');
export const chatScope = (chatId: string) => scope(`chat:${chatId}`, 'channel');
export const personScope = (userId: string) => scope(`person:${userId}`, 'meeting');
export const groupScope = (groupId: string) => scope(`group:${groupId}`, 'meeting');

const text = (s: string) => new TextEncoder().encode(s);

/**
 * The made-up tenant most tests start from:
 * - people: alice (OneDrive `d-od-alice`), bob (OneDrive `d-od-bob`), carol (disabled), dave
 *   (no Teams licence).
 * - groups: `g-team` (alice, nested `g-sub`), `g-sub` (bob, carol).
 * - site `s-pol` with libraries `d-docs` and `d-archive`; in `d-docs`: folder `f-hr` holding
 *   `f-hr-sub` (a Word file inside) and a PDF; a text file, an octet-stream `readme.md`, an image
 *   and a OneNote package at the root; folder `f-legal`. Alice's OneDrive has `f-notes` and a file.
 * - team `t-eng` with channels `c-gen` and `c-design`; a conversation in `c-gen`.
 * - chats: group `chat-plan` (topic), group `chat-untitled`, one-to-one `chat-11`, meeting
 *   `chat-meet`.
 * - a meeting organised by alice with one transcript saved two hours ago.
 */
export function world(o: { marker?: string; secret?: string } = {}) {
  const mark = o.marker ? ` ${o.marker}` : '';
  const fake = new FakeMicrosoft();
  fake.secret = o.secret ?? SECRET;
  fake
    .user({
      id: 'u-alice',
      displayName: 'Alice Generated',
      mail: 'alice@contoso-test.example',
      driveId: 'd-od-alice',
    })
    .user({
      id: 'u-bob',
      displayName: 'Bob Generated',
      mail: 'bob@contoso-test.example',
      driveId: 'd-od-bob',
    })
    .user({
      id: 'u-carol',
      displayName: 'Carol Generated',
      mail: 'carol@contoso-test.example',
      enabled: false,
    })
    .user({
      id: 'u-dave',
      displayName: 'Dave Generated',
      mail: 'dave@contoso-test.example',
      noTeams: true,
    })
    .group({ id: 'g-team', displayName: 'Team', members: ['u-alice', 'g-sub'] })
    .group({ id: 'g-sub', displayName: 'Sub', members: ['u-bob', 'u-carol'] })
    .site({ id: 's-pol', displayName: `Policies${mark}`, drives: ['d-docs', 'd-archive'] })
    .drive({ id: 'd-docs', name: 'Documents', driveType: 'documentLibrary' })
    .drive({ id: 'd-archive', name: 'Archive', driveType: 'documentLibrary' })
    .drive({ id: 'd-od-alice', name: 'OneDrive', driveType: 'business' })
    .drive({ id: 'd-od-bob', name: 'OneDrive', driveType: 'business' })
    .item({ id: 'f-hr', driveId: 'd-docs', name: 'HR', kind: 'folder' })
    .item({
      id: 'f-hr-sub',
      driveId: 'd-docs',
      name: 'Contracts',
      kind: 'folder',
      parentId: 'f-hr',
    })
    .item({
      id: 'docx-1',
      driveId: 'd-docs',
      name: `Handbook${mark}.docx`,
      parentId: 'f-hr-sub',
      mimeType: MIME.docx,
      bytes: text('PK generated docx bytes'),
      lastModifiedBy: 'Alice Generated',
    })
    .item({
      id: 'pdf-1',
      driveId: 'd-docs',
      name: 'Policy.pdf',
      parentId: 'f-hr',
      mimeType: MIME.pdf,
      bytes: text('%PDF generated'),
    })
    .item({
      id: 'txt-1',
      driveId: 'd-docs',
      name: 'notes.txt',
      mimeType: MIME.text,
      bytes: text(`Generated text${mark}`),
      lastModifiedBy: 'Bob Generated',
    })
    .item({
      id: 'md-1',
      driveId: 'd-docs',
      name: 'readme.md',
      mimeType: MIME.octet,
      bytes: text('# Generated'),
    })
    .item({
      id: 'png-1',
      driveId: 'd-docs',
      name: 'diagram.png',
      mimeType: MIME.png,
      bytes: text('png'),
    })
    .item({ id: 'note-1', driveId: 'd-docs', name: 'Notebook', kind: 'package' })
    .item({ id: 'f-legal', driveId: 'd-docs', name: 'Legal', kind: 'folder' })
    .item({
      id: 'arch-1',
      driveId: 'd-archive',
      name: 'old.txt',
      mimeType: MIME.text,
      bytes: text('old'),
    })
    .item({ id: 'f-notes', driveId: 'd-od-alice', name: 'Notes', kind: 'folder' })
    .item({
      id: 'alice-1',
      driveId: 'd-od-alice',
      name: 'alice.md',
      parentId: 'f-notes',
      mimeType: MIME.markdown,
      bytes: text('# Alice'),
    })
    .team({
      id: 't-eng',
      displayName: 'Engineering',
      channels: [
        { id: 'c-gen', displayName: 'General' },
        { id: 'c-design', displayName: 'Design' },
      ],
    })
    .thread({
      teamId: 't-eng',
      channelId: 'c-gen',
      root: {
        id: 'm-1',
        createdDateTime: ago(3 * HOUR),
        author: 'Alice Generated',
        subject: `Launch plan${mark}`,
        html: `<p>Plan for the launch${mark}</p><ul><li>one</li><li>two</li></ul>`,
      },
      replies: [
        {
          id: 'm-1-r1',
          createdDateTime: ago(2 * HOUR),
          author: 'Bob Generated',
          text: `Agreed${mark}`,
        },
      ],
    })
    .chat({
      id: 'chat-plan',
      chatType: 'group',
      topic: `Planning${mark}`,
      members: ['Alice Generated', 'Bob Generated', 'Dave Generated'],
      memberIds: ['u-alice', 'u-bob', 'u-dave'],
      messages: [
        {
          id: 'cm-1',
          createdDateTime: ago(5 * HOUR),
          author: 'Alice Generated',
          text: `Morning${mark}`,
        },
      ],
    })
    .chat({
      id: 'chat-untitled',
      chatType: 'group',
      members: ['Alice Generated', 'Bob Generated', 'Carol Generated', 'Dave Generated'],
      memberIds: ['u-alice', 'u-bob'],
      messages: [],
    })
    .chat({
      id: 'chat-11',
      chatType: 'oneOnOne',
      members: ['Alice Generated', 'Bob Generated'],
      memberIds: ['u-alice', 'u-bob'],
      messages: [{ id: 'p-1', createdDateTime: ago(HOUR), text: 'private' }],
    })
    .chat({
      id: 'chat-meet',
      chatType: 'meeting',
      topic: 'Meeting chat',
      members: ['Alice Generated', 'Bob Generated'],
      memberIds: ['u-alice'],
      messages: [],
    })
    .meeting({
      id: 'meet-1',
      organiserId: 'u-alice',
      subject: `Weekly review${mark}`,
      startDateTime: ago(3 * HOUR),
      transcripts: [
        {
          id: 'tr-1',
          createdDateTime: ago(2 * HOUR),
          vtt: [
            'WEBVTT',
            '',
            '00:00:00.000 --> 00:00:02.000',
            `<v Alice Generated>Hello everyone${mark}.</v>`,
            '',
            '00:00:02.000 --> 00:00:04.000',
            '<v Alice Generated>Shall we start?</v>',
            '',
            '00:00:04.000 --> 00:00:06.000',
            '<v Bob Generated>Yes.</v>',
          ].join('\n'),
        },
      ],
    });
  return fake;
}

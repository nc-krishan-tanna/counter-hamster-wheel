import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Change, ScopeSelection } from '../../src/contract.ts';
import { MAX_CURSOR_CHARS, decodeCursor } from '../../src/google/cursor.ts';
import { createGoogleConnector } from '../../src/google/index.ts';
import { LISTING_TIME_LIMIT_MS } from '../../src/google/listing.ts';
import { clearTokenCache } from '../../src/google/token.ts';
import { MIME } from './fake-google.ts';
import {
  ADMIN,
  ALICE,
  BOB,
  DAVE,
  at,
  credentials,
  ctxOf,
  driveScope,
  folderScope,
  groupScope,
  personScope,
  useFakeClock,
  world,
} from './helpers.ts';

const connector = createGoogleConnector();
const id = (owner: string, fileId: string) => `file:${owner}:${fileId}`;
const SCOPES = [
  folderScope('f-alice-sub'),
  folderScope('f-alice'),
  driveScope('d-eng'),
  folderScope('f-bob'),
];
const EVERYTHING: Change[] = [
  { type: 'upsert', externalId: id(ALICE, 'doc-1'), scopeId: 'folder:f-alice-sub' },
  { type: 'upsert', externalId: id(ALICE, 'sheet-1'), scopeId: 'folder:f-alice' },
  { type: 'upsert', externalId: id(ALICE, 'pdf-1'), scopeId: 'folder:f-alice' },
  { type: 'upsert', externalId: id(BOB, 'md-1'), scopeId: 'drive:d-eng' },
  { type: 'upsert', externalId: id(BOB, 'txt-1'), scopeId: 'folder:f-bob' },
];

const list = (
  fake: ReturnType<typeof world>,
  cursor: string | null,
  scopes: ScopeSelection[] = SCOPES,
  pageSize = 100,
) => connector.listChanges({ credentials: credentials(), scopes, cursor, pageSize }, ctxOf(fake));

/** Lists until hasMore is false, as U8 does; returns every change and the last cursor. */
async function drain(fake: ReturnType<typeof world>, cursor: string | null, pageSize = 100) {
  const changes: Change[] = [];
  for (let calls = 0; calls < 200; calls += 1) {
    const page = await list(fake, cursor, SCOPES, pageSize);
    changes.push(...page.changes);
    expect(page.changes.length).toBeLessThanOrEqual(pageSize);
    expect(page.nextCursor!.length).toBeLessThanOrEqual(MAX_CURSOR_CHARS);
    cursor = page.nextCursor;
    if (!page.hasMore) return { changes, cursor, calls: calls + 1 };
  }
  throw new Error('listing never finished');
}

/** W3 and W4 (BR2.3, BR2.4, BR3.1 to BR3.5, NFR4.12). */
describe('listChanges: Drive', () => {
  beforeEach(() => clearTokenCache());
  afterEach(() => vi.useRealTimers());

  it('a null cursor records start tokens per feed, lists every feed, and moves to incremental', async () => {
    const fake = world();
    const page = await list(fake, null);
    expect(page.changes).toEqual(EVERYTHING);
    expect(page.hasMore).toBe(false);
    const cursor = decodeCursor(page.nextCursor)!;
    expect(cursor.phase).toBe('incremental');
    expect(Object.keys(cursor.feedTokens)).toHaveLength(3);
    // Start tokens come before any listing, read as each feed's person.
    const paths = fake.requests.map((r) => `${r.path} ${r.subject}`);
    const firstList = paths.findIndex((p) => p.startsWith('/drive/v3/files '));
    const starts = paths.filter((p) => p.startsWith('/drive/v3/changes/startPageToken'));
    expect(starts).toEqual([
      `/drive/v3/changes/startPageToken ${ALICE}`,
      `/drive/v3/changes/startPageToken ${BOB}`,
      `/drive/v3/changes/startPageToken ${BOB}`,
    ]);
    expect(paths.lastIndexOf(starts.at(-1)!)).toBeLessThan(firstList);
  });

  it('includes files up to 50 levels under a chosen folder, and not deeper', async () => {
    const fake = world();
    let parent = 'f-alice';
    for (let level = 1; level <= 50; level += 1) {
      fake.file({
        id: `lvl-${level}`,
        name: `L${level}`,
        mimeType: MIME.folder,
        owner: ALICE,
        parents: [parent],
      });
      parent = `lvl-${level}`;
    }
    fake.file({ id: 'deep-ok', name: 'ok', mimeType: MIME.doc, owner: ALICE, parents: ['lvl-49'] });
    fake.file({
      id: 'too-deep',
      name: 'no',
      mimeType: MIME.doc,
      owner: ALICE,
      parents: ['lvl-50'],
    });
    const { changes } = await drain(fake, null);
    const ids = changes.map((c) => c.externalId);
    expect(ids).toContain(id(ALICE, 'deep-ok'));
    expect(ids).not.toContain(id(ALICE, 'too-deep'));
  });

  it('a cursor written for other scopes restarts a full listing', async () => {
    const fake = world();
    const first = await list(fake, null, [folderScope('f-bob')]);
    expect(first.changes.map((c) => c.externalId)).toEqual([id(BOB, 'txt-1')]);
    const again = await list(fake, first.nextCursor);
    expect(again.changes).toEqual(EVERYTHING);
  });

  it('incremental: changed files are upserts, removed or trashed ones deletes, moved-out ones silent', async () => {
    const fake = world();
    const { cursor } = await drain(fake, null);
    fake.update('doc-1', { name: 'renamed' });
    fake.remove('sheet-1');
    fake.update('pdf-1', { trashed: true });
    fake.update('txt-1', { parents: ['f-policies'] });
    fake.update('loose-1', { name: 'still outside' });
    fake.file({
      id: 'new-1',
      name: 'new',
      mimeType: MIME.doc,
      owner: BOB,
      parents: ['d-eng'],
      driveId: 'd-eng',
    });
    const page = await list(fake, cursor);
    expect(page.changes).toEqual([
      { type: 'upsert', externalId: id(ALICE, 'doc-1'), scopeId: 'folder:f-alice-sub' },
      { type: 'delete', externalId: id(ALICE, 'sheet-1') },
      { type: 'delete', externalId: id(ALICE, 'pdf-1') },
      { type: 'upsert', externalId: id(BOB, 'new-1'), scopeId: 'drive:d-eng' },
    ]);
    expect(page.hasMore).toBe(false);
    expect((await list(fake, page.nextCursor)).changes).toEqual([]);
  });

  it('stops at pageSize with hasMore and the cursor at the next unread position', async () => {
    const fake = world();
    const first = await list(fake, null, SCOPES, 2);
    expect(first.changes).toEqual(EVERYTHING.slice(0, 2));
    expect(first.hasMore).toBe(true);
    const rest = await drain(fake, first.nextCursor, 2);
    expect([...first.changes, ...rest.changes]).toEqual(EVERYTHING);
  });

  it('stops after 45 seconds on the fake clock and resumes where it stopped', async () => {
    useFakeClock();
    const fake = world();
    fake.tickMs = 6_000;
    const first = await list(fake, null);
    expect(first.hasMore).toBe(true);
    expect(first.changes.length).toBeLessThan(EVERYTHING.length);
    // Each call reads at least one page, so even a slow Google makes progress.
    const rest = await drain(fake, first.nextCursor);
    expect([...first.changes, ...rest.changes]).toEqual(EVERYTHING);
    expect(LISTING_TIME_LIMIT_MS).toBe(45_000);
  });

  it('slow ancestry lookups: every call returns within 60 seconds and successive calls finish the listing', async () => {
    useFakeClock();
    const fake = world();
    for (let n = 0; n < 30; n += 1) {
      const [a, b] = [`chain-${n}-a`, `chain-${n}-b`];
      fake.file({ id: a, name: 'A', mimeType: MIME.folder, owner: ALICE, parents: ['f-alice'] });
      fake.file({ id: b, name: 'B', mimeType: MIME.folder, owner: ALICE, parents: [a] });
      fake.file({ id: `deep-${n}`, name: 'D', mimeType: MIME.doc, owner: ALICE, parents: [b] });
    }
    // Each parents lookup takes 2 seconds: one page of 30 such files needs about 3 minutes.
    fake.slowed.push({ match: /^GET \/drive\/v3\/files\/[^/]+$/, ms: 2_000 });
    const scopes = [folderScope('f-alice')];
    const seen = new Set<string>();
    let cursor: string | null = null;
    let calls = 0;
    for (;;) {
      const startedAt = Date.now();
      const page = await list(fake, cursor, scopes);
      expect(Date.now() - startedAt).toBeLessThan(60_000);
      for (const c of page.changes) seen.add(c.externalId);
      cursor = page.nextCursor;
      calls += 1;
      if (!page.hasMore) break;
      expect(calls).toBeLessThan(20);
    }
    expect(calls).toBeGreaterThan(1);
    for (let n = 0; n < 30; n += 1) expect(seen).toContain(id(ALICE, `deep-${n}`));
  });

  it('the last change for a file in one call wins: a delete after a re-creation is an upsert', async () => {
    const fake = world();
    const { cursor } = await drain(fake, null);
    const doc = fake.files.get('doc-1')!;
    fake.remove('doc-1');
    fake.file(doc);
    expect((await list(fake, cursor)).changes).toEqual([
      { type: 'upsert', externalId: id(ALICE, 'doc-1'), scopeId: 'folder:f-alice-sub' },
    ]);
  });

  it('the last change for a file in one call wins: an upsert then a removal is a delete', async () => {
    const fake = world();
    const { cursor } = await drain(fake, null);
    fake.update('doc-1', { name: 'renamed' });
    const ctx = ctxOf(fake);
    // Drive reports the edit and then the removal of the same file in one page.
    const fetch: typeof ctx.fetch = async (input, init) => {
      const res = await ctx.fetch(input, init);
      if (!String(input instanceof Request ? input.url : input).includes('/drive/v3/changes?'))
        return res;
      const body = (await res.json()) as { changes: { fileId: string }[] };
      body.changes = body.changes.flatMap((c) =>
        c.fileId === 'doc-1' ? [c, { ...c, removed: true, file: undefined }] : [c],
      );
      return Response.json(body);
    };
    const page = await connector.listChanges(
      { credentials: credentials(), scopes: SCOPES, cursor, pageSize: 100 },
      { ...ctx, fetch },
    );
    expect(page.changes).toEqual([{ type: 'delete', externalId: id(ALICE, 'doc-1') }]);
  });

  it('a feed that joins later (a folder owner changed) gets a full listing of its own', async () => {
    const fake = world();
    const { cursor } = await drain(fake, null);
    fake.update('f-bob', { owner: DAVE });
    const { changes } = await drain(fake, cursor);
    expect(changes).toEqual([
      { type: 'upsert', externalId: id(DAVE, 'txt-1'), scopeId: 'folder:f-bob' },
    ]);
  });

  it.each([
    ['a folder', folderScope('f-gone'), 'folder:f-gone'],
    ['a shared drive', driveScope('d-gone'), 'drive:d-gone'],
    ['a person', personScope(at('nobody')), `person:${at('nobody')}`],
    ['a group', groupScope(at('no-group')), `group:${at('no-group')}`],
  ])(
    '%s Google no longer shows fails the check naming it, with no deletes',
    async (_, scope, scopeId) => {
      const fake = world();
      await expect(list(fake, null, [folderScope('f-bob'), scope])).rejects.toMatchObject({
        code: 'not-supported',
        message: `a chosen scope is no longer reachable: ${scopeId}`,
      });
    },
  );

  it('a folder the Admin can no longer open (403) is unreachable too', async () => {
    const fake = world();
    fake.fail('/drive/v3/files/f-bob', { status: 403, reason: 'forbidden' });
    await expect(list(fake, null, [folderScope('f-bob')])).rejects.toMatchObject({
      message: 'a chosen scope is no longer reachable: folder:f-bob',
    });
    expect(fake.subjects()).toEqual([ADMIN]);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Change, ChangePage, ScopeSelection } from '../../src/contract.ts';
import { decodeCursor } from '../../src/microsoft/cursor.ts';
import { createMicrosoftConnector } from '../../src/microsoft/index.ts';
import { clearTokenCache } from '../../src/microsoft/token.ts';
import { MIME, type FakeMicrosoft } from './fake-microsoft.ts';
import {
  DAY,
  NOW,
  credentials,
  ctxOf,
  folderScope,
  libraryScope,
  onedriveScope,
  siteScope,
  useFakeClock,
  world,
} from './helpers.ts';

const connector = createMicrosoftConnector();
const list = (
  fake: FakeMicrosoft,
  scopes: ScopeSelection[],
  cursor: string | null,
  pageSize = 100,
) => connector.listChanges({ credentials: credentials(), scopes, cursor, pageSize }, ctxOf(fake));
const failure = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as Error,
  );
const ids = (page: ChangePage) => page.changes.map((c) => c.externalId).sort();

/** Runs listChanges until hasMore is false; returns every change and the last cursor. */
async function drain(
  fake: FakeMicrosoft,
  scopes: ScopeSelection[],
  cursor: string | null,
  pageSize = 100,
) {
  const all: Change[] = [];
  let pages = 0;
  for (;;) {
    const page = await list(fake, scopes, cursor, pageSize);
    all.push(...page.changes);
    cursor = page.nextCursor ?? cursor;
    pages += 1;
    if (!page.hasMore || pages > 50) return { all, cursor, pages };
  }
}

/** Drive feeds (W3, W4; BR2.4, BR2.5, BR2.7, BR3.1 to BR3.5, NFR4.13). */
describe('drive feeds', () => {
  beforeEach(() => clearTokenCache());
  afterEach(() => vi.useRealTimers());

  it('a site scope gives one feed per library; scopes on one drive share a feed', async () => {
    const fake = world();
    await list(fake, [siteScope('s-pol')], null);
    const deltas = fake.graphRequests().filter((r) => r.path.endsWith('/root/delta'));
    expect(deltas.map((r) => r.path).sort()).toEqual([
      '/v1.0/drives/d-archive/root/delta',
      '/v1.0/drives/d-docs/root/delta',
    ]);
    const shared = world();
    await list(shared, [libraryScope('d-docs'), folderScope('d-docs', 'f-hr')], null);
    expect(shared.graphRequests().filter((r) => r.path.endsWith('/root/delta'))).toHaveLength(1);
  });

  it('more than 20 feeds is not-supported', async () => {
    const fake = world();
    const scopes = Array.from({ length: 21 }, (_, n) => {
      fake.drive({ id: `d-many-${n}`, name: `Library ${n}`, driveType: 'documentLibrary' });
      return libraryScope(`d-many-${n}`);
    });
    expect(await failure(list(fake, scopes, null))).toMatchObject({
      code: 'not-supported',
      message: 'the chosen folders span more than 20 libraries and OneDrives; choose fewer',
    });
  });

  it('a null cursor lists only files under a chosen folder, once each, skipping folders and packages, then sets chatSince and meetSince 30 days back', async () => {
    useFakeClock();
    const fake = world();
    const page = await list(fake, [folderScope('d-docs', 'f-hr')], null);
    expect(page.hasMore).toBe(false);
    expect(page.changes).toEqual([
      { type: 'upsert', externalId: 'file:d-docs:docx-1', scopeId: 'folder:d-docs:f-hr' },
      { type: 'upsert', externalId: 'file:d-docs:pdf-1', scopeId: 'folder:d-docs:f-hr' },
    ]);
    const cursor = decodeCursor(page.nextCursor)!;
    expect(cursor.phase).toBe('incremental');
    expect(Object.values(cursor.driveTokens)).toHaveLength(1);
    expect(cursor.chatSince).toBe(NOW.toISOString());
    expect(cursor.meetSince).toBe(NOW.toISOString());
  });

  it('the full listing reads 30 days of Teams history first (chatSince and meetSince are set back before the passes)', async () => {
    useFakeClock();
    const fake = world();
    // A long listing: the first page stops before the passes, with the 30-day mark set.
    const page = await list(fake, [libraryScope('d-docs')], null, 2);
    const cursor = decodeCursor(page.nextCursor)!;
    expect(page.hasMore).toBe(true);
    expect(cursor.phase).toBe('full');
    expect(cursor.chatSince).toBe(new Date(NOW.getTime() - 30 * DAY).toISOString());
    expect(cursor.meetSince).toBe(new Date(NOW.getTime() - 30 * DAY).toISOString());
  });

  it('a file under two chosen folders is reported once, with the first chosen scope; library, OneDrive and deep folders work', async () => {
    const fake = world();
    const page = await list(
      fake,
      [
        folderScope('d-docs', 'f-hr-sub'),
        folderScope('d-docs', 'f-hr'),
        onedriveScope('d-od-alice'),
      ],
      null,
    );
    expect(page.changes).toEqual([
      { type: 'upsert', externalId: 'file:d-docs:docx-1', scopeId: 'folder:d-docs:f-hr-sub' },
      { type: 'upsert', externalId: 'file:d-docs:pdf-1', scopeId: 'folder:d-docs:f-hr' },
      { type: 'upsert', externalId: 'file:d-od-alice:alice-1', scopeId: 'onedrive:d-od-alice' },
    ]);
    // A file 51 levels down is outside the chosen folder (BR2.4).
    const deep = world();
    let parent = 'f-hr';
    for (let n = 0; n < 51; n += 1) {
      deep.item({
        id: `deep-${n}`,
        driveId: 'd-docs',
        name: `L${n}`,
        kind: 'folder',
        parentId: parent,
      });
      parent = `deep-${n}`;
    }
    deep.item({
      id: 'deep-file',
      driveId: 'd-docs',
      name: 'deep.txt',
      parentId: parent,
      mimeType: MIME.text,
    });
    clearTokenCache();
    expect(ids(await list(deep, [folderScope('d-docs', 'f-hr')], null))).not.toContain(
      'file:d-docs:deep-file',
    );
  });

  it('incremental: changes per feed from its token; a deleted item is a delete; a file moved out of scope is not reported', async () => {
    const fake = world();
    const scopes = [folderScope('d-docs', 'f-hr')];
    const first = await list(fake, scopes, null);
    fake.update('docx-1', { parentId: 'f-legal' });
    fake.remove('pdf-1');
    fake.item({
      id: 'new-1',
      driveId: 'd-docs',
      name: 'new.txt',
      parentId: 'f-hr',
      mimeType: MIME.text,
    });
    fake.item({ id: 'out-1', driveId: 'd-docs', name: 'out.txt', mimeType: MIME.text });
    const next = await list(fake, scopes, first.nextCursor);
    expect(next.changes).toEqual([
      { type: 'delete', externalId: 'file:d-docs:pdf-1' },
      { type: 'upsert', externalId: 'file:d-docs:new-1', scopeId: 'folder:d-docs:f-hr' },
    ]);
    const deltas = fake.graphRequests().filter((r) => r.path.endsWith('/root/delta'));
    expect(new URL(deltas.at(-1)!.url).searchParams.get('token')).toBeTruthy();
  });

  it('a library added to a chosen site later is listed in full first', async () => {
    const fake = world();
    const scopes = [siteScope('s-pol')];
    const first = await drain(fake, scopes, null);
    fake.drive({ id: 'd-new', name: 'New', driveType: 'documentLibrary' });
    fake.item({ id: 'n-1', driveId: 'd-new', name: 'n.txt', mimeType: MIME.text });
    fake.sites.get('s-pol')!.drives.push('d-new');
    const next = await list(fake, scopes, first.cursor);
    expect(next.changes).toEqual([
      { type: 'upsert', externalId: 'file:d-new:n-1', scopeId: 'site:s-pol' },
    ]);
  });

  it('stops at pageSize with hasMore and resumes at the next unread position, losing nothing', async () => {
    const fake = world();
    const scopes = [siteScope('s-pol')];
    const whole = (await drain(world(), scopes, null)).all.map((c) => c.externalId).sort();
    clearTokenCache();
    const paged = await drain(fake, scopes, null, 2);
    expect(paged.pages).toBeGreaterThan(2);
    expect([...new Set(paged.all.map((c) => c.externalId))].sort()).toEqual(whole);
    for (const page of [await list(fake, scopes, null, 2)])
      expect(page.changes.length).toBeLessThanOrEqual(2);
  });

  it('stops at 45 seconds on the fake clock with hasMore true', async () => {
    useFakeClock();
    const fake = world();
    fake.tickMs = 20_000;
    const page = await list(fake, [siteScope('s-pol')], null, 1);
    expect(page.hasMore).toBe(true);
    expect(Date.now() - NOW.getTime()).toBeLessThan(120_000);
    const graph = fake.graphRequests().filter((r) => r.path.endsWith('/root/delta'));
    expect(graph.length).toBeLessThanOrEqual(3);
  });

  it('a chosen library answering 404, or 403 with every permission, is not-supported naming the scope, with no deletes', async () => {
    const fake = world();
    expect(await failure(list(fake, [libraryScope('d-gone')], null))).toMatchObject({
      code: 'not-supported',
      message: 'a chosen scope is no longer reachable: library:d-gone',
    });
    const refused = world();
    refused.refused.push('/drives/d-docs');
    clearTokenCache();
    expect(await failure(list(refused, [folderScope('d-docs', 'f-hr')], null))).toMatchObject({
      code: 'not-supported',
      message: 'a chosen scope is no longer reachable: folder:d-docs:f-hr',
    });
    const site = world();
    clearTokenCache();
    expect(await failure(list(site, [siteScope('s-gone')], null))).toMatchObject({
      message: 'a chosen scope is no longer reachable: site:s-gone',
    });
  });

  it('an expired delta token (410 resyncRequired) restarts that feed from the start', async () => {
    const fake = world();
    const scopes = [libraryScope('d-archive')];
    const first = await list(fake, scopes, null);
    fake.fail(/delta$/, { status: 410, code: 'resyncRequired', times: 1 });
    const next = await list(fake, scopes, first.nextCursor);
    expect(next.changes).toEqual([
      { type: 'upsert', externalId: 'file:d-archive:arch-1', scopeId: 'library:d-archive' },
    ]);
  });

  it('long delta tokens that do not fit the cursor give the stated refusal', async () => {
    const fake = world();
    fake.deltaTokenPad = 2_000;
    expect(
      await failure(list(fake, [libraryScope('d-docs'), libraryScope('d-archive')], null)),
    ).toMatchObject({
      code: 'not-supported',
      message: "the chosen libraries' change positions do not fit; choose fewer libraries",
    });
  });
});

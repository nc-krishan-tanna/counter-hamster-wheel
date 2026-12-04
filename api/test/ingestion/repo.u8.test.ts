import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as repo from '../../src/ingestion/repo.ts';
import { TEST_KIND, u8Fixture, type U8Fixture } from './fixture.ts';

const MINUTE = 60_000;

/** U8 repository (entities.md; scalability design run guard; performance design hot paths). */
describe('ingestion repository', () => {
  let f: U8Fixture;

  beforeAll(async () => {
    f = await u8Fixture();
    await f.kind();
  });
  afterAll(() => f.close());
  beforeEach(() => f.resetIngestion());

  describe('connections', () => {
    it('creates, lists with health computed in SQL, updates and marks removed', async () => {
      const id = await f.inOrg('acme', (trx) =>
        repo.insertConnection(trx, {
          kindId: TEST_KIND,
          displayName: 'Shared drive',
          externalAccountId: 'tenant-1',
          sealedCredentials: { keyVersion: 1, nonce: 'n', ciphertext: 'c', authTag: 'a' },
          createdBy: f.s.acme.ownerId,
        }),
      );
      const listed = await f.inOrg('acme', (trx) => repo.listConnections(trx, new Date()));
      const mine = listed.find((c) => c.connectionId === id);
      expect(mine).toMatchObject({
        kindId: TEST_KIND,
        displayName: 'Shared drive',
        state: 'active',
        health: 'waiting-first-sync',
        scopes: [],
        failingOverAnHour: false,
        providerUnavailable: false,
        builtIn: false,
      });
      // The built-in upload connection is listed too.
      expect(listed.some((c) => c.kindId === 'upload' && c.builtIn)).toBe(true);
      // The sealed value never appears in a listing.
      expect(JSON.stringify(listed)).not.toContain('ciphertext');

      await f.inOrg('acme', (trx) =>
        repo.updateConnection(trx, id, {
          displayName: 'Renamed',
          scopes: [{ scopeId: 'f1', kind: 'folder', label: 'Generated' }],
          state: 'disabled',
        }),
      );
      expect(await f.inOrg('acme', (trx) => repo.getConnection(trx, id))).toMatchObject({
        displayName: 'Renamed',
        scopes: [{ scopeId: 'f1', kind: 'folder', label: 'Generated' }],
        state: 'disabled',
        sealedCredentials: { keyVersion: 1 },
      });
      await f.inOrg('acme', (trx) => repo.markRemoved(trx, id));
      expect(await f.row('connections', { connection_id: id })).toMatchObject({
        state: 'removed',
        removed_at: expect.any(Date),
      });
      expect(
        (await f.inOrg('acme', (trx) => repo.listConnections(trx, new Date()))).map(
          (c) => c.connectionId,
        ),
      ).not.toContain(id);
    });

    it('flags failingOverAnHour only past 60 minutes of failure, and providerUnavailable while the breaker is open', async () => {
      const now = new Date();
      const long = await f.connection('acme', {
        health: 'failed',
        failureKind: 'passing',
        failedSince: new Date(now.getTime() - 61 * MINUTE),
      });
      const short = await f.connection('acme', {
        health: 'failed',
        failureKind: 'passing',
        failedSince: new Date(now.getTime() - 59 * MINUTE),
      });
      await f.su(`INSERT INTO connector_kind_breakers (kind_id, open_until) VALUES ($1, $2)`, [
        TEST_KIND,
        new Date(now.getTime() + 5 * MINUTE),
      ]);
      const listed = await f.inOrg('acme', (trx) => repo.listConnections(trx, now));
      expect(listed.find((c) => c.connectionId === long)).toMatchObject({
        failingOverAnHour: true,
        providerUnavailable: true,
      });
      expect(listed.find((c) => c.connectionId === short)?.failingOverAnHour).toBe(false);
    });

    it('never shows another organisation its connections', async () => {
      const id = await f.connection('globex');
      expect(await f.inOrg('acme', (trx) => repo.getConnection(trx, id))).toBeUndefined();
      expect(
        (await f.inOrg('acme', (trx) => repo.listConnections(trx, new Date()))).map(
          (c) => c.connectionId,
        ),
      ).not.toContain(id);
    });
  });

  describe('run guard', () => {
    it('requestSync flips sync_pending once and says whether to enqueue', async () => {
      const id = await f.connection('acme');
      expect(await f.inOrg('acme', (trx) => repo.requestSync(trx, id, 'push'))).toBe(true);
      expect(await f.inOrg('acme', (trx) => repo.requestSync(trx, id, 'scheduled'))).toBe(false);
      expect(await f.row('connections', { connection_id: id })).toMatchObject({
        sync_pending: true,
        sync_trigger: 'push',
      });
    });

    it('a run start claims sync_running_until only when free, clears sync_pending, and finish clears the claim', async () => {
      const id = await f.connection('acme');
      await f.inOrg('acme', (trx) => repo.requestSync(trx, id, 'push'));
      const now = new Date();
      expect(await f.inOrg('acme', (trx) => repo.claimRun(trx, id, now))).toBe(true);
      expect(await f.row('connections', { connection_id: id })).toMatchObject({
        sync_pending: false,
        sync_running_until: expect.any(Date),
      });
      expect(await f.inOrg('acme', (trx) => repo.claimRun(trx, id, now))).toBe(false);
      // A push during the run asks again: one follow-up.
      expect(await f.inOrg('acme', (trx) => repo.requestSync(trx, id, 'push'))).toBe(true);
      await f.inOrg('acme', (trx) => repo.releaseRun(trx, id));
      expect((await f.row('connections', { connection_id: id }))?.sync_running_until).toBeNull();
      expect(await f.inOrg('acme', (trx) => repo.claimRun(trx, id, now))).toBe(true);
      // A claim whose 10 minutes have passed is free again (a worker died mid-run).
      expect(
        await f.inOrg('acme', (trx) =>
          repo.claimRun(trx, id, new Date(now.getTime() + 11 * MINUTE)),
        ),
      ).toBe(true);
    });
  });

  describe('pages', () => {
    const entry = (externalId: string, hash: string, sourceDocumentId = randomUUID()) => ({
      externalId,
      sourceDocumentId,
      scopeId: 'folder-1',
      metadata: {
        kind: 'document' as const,
        title: `Generated ${externalId}`,
        url: null,
        author: null,
        sourceTimestamp: new Date('2026-11-01T10:00:00Z'),
      },
      change: {
        type: 'store' as const,
        contentHash: hash,
        textRef: `t/${externalId}/${hash}`,
        rawRef: null,
        excerptIndex: [{ start: 0, end: 4, hash: 'p' }],
        textLength: 4,
        textExpiresAt: null,
      },
    });

    it('page check answers each known external id with its current hash', async () => {
      const c = await f.connection('acme');
      const d = await f.document('acme', c, { externalId: 'known' });
      await f.docVersion('acme', d, { n: 1, hash: 'h-known' });
      const found = await f.inOrg('acme', (trx) => repo.checkPage(trx, c, ['known', 'new-one']));
      expect(found.get('known')).toMatchObject({
        sourceDocumentId: d,
        currentContentHash: 'h-known',
      });
      expect(found.has('new-one')).toBe(false);
    });

    it('page commit writes documents, versions and the cursor together; a repeated commit writes nothing new', async () => {
      const c = await f.connection('acme');
      const page = [entry('a', 'ha'), entry('b', 'hb')];
      const first = await f.inOrg('acme', (trx) =>
        repo.commitPage(trx, { connectionId: c, entries: page, nextCursor: 'cursor-2' }),
      );
      expect(first.changed.map((x) => x.contentHash).sort()).toEqual(['ha', 'hb']);
      expect((await f.row('connections', { connection_id: c }))?.cursor).toBe('cursor-2');
      const again = await f.inOrg('acme', (trx) =>
        repo.commitPage(trx, {
          connectionId: c,
          entries: [entry('a', 'ha'), entry('b', 'hb')],
          nextCursor: 'cursor-2',
        }),
      );
      expect(again.changed).toEqual([]);
      const { rows } = await f.su(
        `SELECT count(*)::int AS n FROM source_document_versions v JOIN source_documents d USING (source_document_id) WHERE d.connection_id = $1`,
        [c],
      );
      expect(rows[0]!.n).toBe(2);
    });

    it('an edited document gets version 2; a deletion marks it deleted-at-source and keeps its versions', async () => {
      const c = await f.connection('acme');
      await f.inOrg('acme', (trx) =>
        repo.commitPage(trx, { connectionId: c, entries: [entry('a', 'v1')], nextCursor: null }),
      );
      const edited = await f.inOrg('acme', (trx) =>
        repo.commitPage(trx, { connectionId: c, entries: [entry('a', 'v2')], nextCursor: null }),
      );
      expect(edited.changed).toMatchObject([{ contentHash: 'v2', versionNumber: 2 }]);
      const doc = await f.row('source_documents', { connection_id: c, external_id: 'a' });
      expect(doc).toMatchObject({
        current_version: 2,
        current_content_hash: 'v2',
        status: 'active',
      });
      await f.inOrg('acme', (trx) =>
        repo.commitPage(trx, {
          connectionId: c,
          entries: [{ ...entry('a', 'x'), change: { type: 'delete' as const } }],
          nextCursor: null,
        }),
      );
      expect(await f.row('source_documents', { connection_id: c, external_id: 'a' })).toMatchObject(
        {
          status: 'deleted-at-source',
          deleted_at_source_at: expect.any(Date),
          current_version: 2,
        },
      );
    });
  });

  describe('scheduler and clean-up queries', () => {
    it('returns due active connections of non-built-in kinds whose breaker is closed and which await no Admin', async () => {
      const past = new Date(Date.now() - MINUTE);
      const due = await f.connection('acme', { nextCheckAt: past });
      const never = await f.connection('acme', { nextCheckAt: null });
      await f.connection('acme', { nextCheckAt: new Date(Date.now() + 10 * MINUTE) });
      await f.connection('acme', { nextCheckAt: past, state: 'disabled' });
      await f.connection('acme', { nextCheckAt: past, health: 'failed', failureKind: 'access' });
      await f.connection('acme', {
        nextCheckAt: past,
        health: 'failed',
        failureKind: 'connector-unavailable',
      });
      const passing = await f.connection('acme', {
        nextCheckAt: past,
        health: 'failed',
        failureKind: 'passing',
      });
      const ids = (await f.inOrg('acme', (trx) => repo.dueConnections(trx, new Date()))).map(
        (c) => c.connectionId,
      );
      expect(ids.sort()).toEqual([due, never, passing].sort());

      await f.su(`INSERT INTO connector_kind_breakers (kind_id, open_until) VALUES ($1, $2)`, [
        TEST_KIND,
        new Date(Date.now() + 5 * MINUTE),
      ]);
      expect(await f.inOrg('acme', (trx) => repo.dueConnections(trx, new Date()))).toEqual([]);
    });

    it('finds versions with expired text, and versions older than a retention period, 200 at a time', async () => {
      const c = await f.connection('acme');
      const old = new Date(Date.now() - 40 * 86_400_000);
      for (let i = 0; i < 205; i += 1) {
        const d = await f.document('acme', c);
        await f.docVersion('acme', d, {
          n: 1,
          textExpiresAt: new Date(Date.now() - MINUTE),
          storedAt: old,
          rawRef: `raw-${i}`,
        });
      }
      const fresh = await f.document('acme', c);
      await f.docVersion('acme', fresh, { n: 1, textExpiresAt: new Date(Date.now() + MINUTE) });
      const expired = await f.inOrg('acme', (trx) => repo.expiredText(trx, new Date()));
      expect(expired).toHaveLength(200);
      expect(expired.every((v) => v.sourceDocumentId !== fresh)).toBe(true);
      const older = await f.inOrg('acme', (trx) =>
        repo.versionsStoredBefore(trx, new Date(Date.now() - 30 * 86_400_000)),
      );
      expect(older).toHaveLength(200);
      expect(older[0]).toMatchObject({ rawRef: expect.stringMatching(/^raw-/) });
    });
  });
});

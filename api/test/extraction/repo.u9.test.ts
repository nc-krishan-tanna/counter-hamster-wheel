import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as repo from '../../src/extraction/repo.ts';
import { withOrganisation } from '../../src/db/with-organisation.ts';
import { hashOf, u9Fixture, type U9Fixture } from './setup.ts';

const T0 = new Date('2026-12-10T10:00:00.000Z');
const later = (ms: number) => new Date(T0.getTime() + ms);
const TODAY = '2026-12-10';

/** U9 plan Step 9: the extraction store (entities.md; BR1.1, BR1.2, BR1.5, BR4.2, BR5.4, BR7.3; SD2; NFR10.2). */
describe('extraction repository', () => {
  let f: U9Fixture;
  let doc: string;

  beforeAll(async () => {
    f = await u9Fixture();
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetExtraction();
    doc = await f.doc();
  });

  const open = (hash = hashOf(1), o: Partial<repo.OpenRunInput> = {}) =>
    f.inOrg('acme', (trx) =>
      repo.openRun(trx, {
        sourceDocumentId: doc,
        contentHash: hash,
        changedAt: T0,
        queue: 'changed',
        trigger: 'push',
        jobCreatedAt: T0,
        ...o,
      }),
    );
  const run = async (runId: string) =>
    (await f.su(`SELECT * FROM extraction_runs WHERE run_id = $1`, [runId])).rows[0]!;
  const claimed = async (hash = hashOf(1)) => {
    const r = await open(hash);
    const c = await f.inOrg('acme', (trx) => repo.claim(trx, r!.runId));
    expect(c).toMatchObject({ outcome: 'claimed' });
    return r!.runId;
  };

  describe('opening a run', () => {
    it('creates a waiting run once; a repeat delivery answers the same run', async () => {
      const a = await open();
      const b = await open();
      expect(a).toMatchObject({ status: 'waiting', batchesDone: 0, newer: false, created: true });
      expect(b).toMatchObject({ runId: a!.runId, status: 'waiting', created: false });
      expect((await run(a!.runId)).changed_at).toEqual(T0);
    });

    it.each(['done', 'gone', 'superseded'])('answers a %s run as it is', async (status) => {
      const a = await open();
      await f.su(`UPDATE extraction_runs SET status = $2, finished_at = now() WHERE run_id = $1`, [
        a!.runId,
        status,
      ]);
      expect(await open()).toMatchObject({ runId: a!.runId, status });
    });

    it('resets a failed run only for a job created after it ended (BR1.5)', async () => {
      const a = await open();
      await f.su(
        `UPDATE extraction_runs SET status = 'failed', attempts = 3, batches_done = 2, finished_at = $2 WHERE run_id = $1`,
        [a!.runId, later(60_000)],
      );
      expect(await open(hashOf(1), { jobCreatedAt: T0 })).toMatchObject({ status: 'failed' });
      expect(await open(hashOf(1), { jobCreatedAt: later(120_000) })).toMatchObject({
        status: 'waiting',
        batchesDone: 2,
        reset: true,
      });
      expect(await run(a!.runId)).toMatchObject({ attempts: 0, finished_at: null });
    });

    it('marks older waiting runs superseded when a newer version is announced, and says so to an older one', async () => {
      const old = await open(hashOf(1), { changedAt: T0 });
      const fresh = await open(hashOf(2), { changedAt: later(1000) });
      expect((await run(old!.runId)).status).toBe('superseded');
      expect(fresh).toMatchObject({ status: 'waiting', newer: false });
      const late = await open(hashOf(3), { changedAt: later(-5000) });
      expect(late).toMatchObject({ newer: true });
    });

    it('answers undefined for a document of another organisation', async () => {
      const other = await f.doc('globex');
      expect(
        await f.inOrg('acme', (trx) =>
          repo.openRun(trx, {
            sourceDocumentId: other,
            contentHash: hashOf(1),
            changedAt: T0,
            queue: 'changed',
            trigger: null,
            jobCreatedAt: T0,
          }),
        ),
      ).toBeUndefined();
    });
  });

  describe('lease', () => {
    it('claim takes an empty lease, refuses a live one with busy, and takes an expired one back', async () => {
      const first = await claimed(hashOf(1));
      expect((await run(first)).status).toBe('reading');
      const other = await open(hashOf(2), { changedAt: later(1000) });
      expect(await f.inOrg('acme', (trx) => repo.claim(trx, other!.runId))).toEqual({
        outcome: 'busy',
      });
      await f.su(
        `UPDATE extraction_documents SET locked_until = now() - interval '1 second' WHERE source_document_id = $1`,
        [doc],
      );
      expect(await f.inOrg('acme', (trx) => repo.claim(trx, other!.runId))).toMatchObject({
        outcome: 'claimed',
      });
      expect((await run(first)).status).toBe('superseded');
    });

    it('renew moves locked_until and heartbeat_at on the database clock; a lost lease refuses writes', async () => {
      const runId = await claimed();
      await f.su(
        `UPDATE extraction_documents SET locked_until = now() + interval '5 seconds' WHERE source_document_id = $1`,
        [doc],
      );
      expect(await f.inOrg('acme', (trx) => repo.renew(trx, runId))).toBe(true);
      const { rows } = await f.su(
        `SELECT locked_until > now() + interval '100 seconds' AS moved FROM extraction_documents WHERE source_document_id = $1`,
        [doc],
      );
      expect(rows[0]).toEqual({ moved: true });
      expect((await run(runId)).heartbeat_at).not.toBeNull();
      await f.su(
        `UPDATE extraction_documents SET locked_until = now() - interval '1 second' WHERE source_document_id = $1`,
        [doc],
      );
      expect(await f.inOrg('acme', (trx) => repo.renew(trx, runId))).toBe(false);
      await expect(
        f.inOrg('acme', (trx) =>
          repo.recordBatch(trx, runId, { batchIndex: 0, passageHashes: ['p1'], statements: [] }),
        ),
      ).rejects.toMatchObject({ code: 'lease-lost' });
      expect((await run(runId)).batches_done).toBe(0);
    });
  });

  describe('batches', () => {
    const statement = (fingerprint: string) => ({
      fingerprint,
      confidence: 'high' as const,
      match: 'new-item' as const,
      targetItemId: null,
      outcome: 'proposed' as const,
      proposalId: null,
      excerpt: 'Generated excerpt.',
      passageStart: 0,
      passageEnd: 10,
    });

    it('records statements, marks passages read and moves batchesDone in one go; a retry records nothing twice', async () => {
      const runId = await claimed();
      const batch = {
        batchIndex: 0,
        passageHashes: ['p1', 'p2'],
        statements: [statement('fa'), statement('fb')],
      };
      expect(await f.inOrg('acme', (trx) => repo.recordBatch(trx, runId, batch))).toEqual({
        batchesDone: 1,
      });
      expect(await f.inOrg('acme', (trx) => repo.recordBatch(trx, runId, batch))).toEqual({
        batchesDone: 1,
      });
      expect(await f.inOrg('acme', (trx) => repo.readPassages(trx, doc))).toEqual(['p1', 'p2']);
      expect(await run(runId)).toMatchObject({
        batches_done: 1,
        passages_read: 2,
        statements_found: 2,
      });
      const { rows } = await f.su(`SELECT count(*)::int AS n FROM extraction_statements`);
      expect(rows[0]).toEqual({ n: 2 });
    });

    it('refuses a batch ahead of batchesDone with extraction-conflict', async () => {
      const runId = await claimed();
      await expect(
        f.inOrg('acme', (trx) =>
          repo.recordBatch(trx, runId, { batchIndex: 3, passageHashes: [], statements: [] }),
        ),
      ).rejects.toMatchObject({ code: 'extraction-conflict' });
    });
  });

  describe('daily cap (SD2)', () => {
    const reserve = (runId: string, batchIndex: number, size: number, cap: number) =>
      f.inOrg('acme', (trx) => repo.reserve(trx, { runId, batchIndex, size, cap, day: TODAY }));
    const used = async () =>
      (await f.su(`SELECT used FROM extraction_usage WHERE day = $1`, [TODAY])).rows[0]?.used;

    it('refuses everything at cap 0', async () => {
      expect(await reserve(await claimed(), 0, 10, 0)).toBe(0);
      expect(await used()).toBe(0);
    });

    it('cuts a batch to what is left, and does not reserve twice for the same batch', async () => {
      const runId = await claimed();
      expect(await reserve(runId, 0, 30, 40)).toBe(30);
      expect(await reserve(runId, 0, 30, 40)).toBe(30);
      expect(await reserve(runId, 1, 30, 40)).toBe(10);
      expect(await used()).toBe(40);
    });

    it('gives back a reservation that never reached the model', async () => {
      const runId = await claimed();
      await reserve(runId, 0, 25, 100);
      await f.inOrg('acme', (trx) => repo.giveBack(trx, runId, TODAY));
      expect(await used()).toBe(0);
      expect(await run(runId)).toMatchObject({ reserved_batch: null, reserved_size: null });
    });

    it('never passes the cap under 30 concurrent reservations', async () => {
      const runs: string[] = [];
      for (let i = 0; i < 30; i++) {
        const d = await f.doc();
        const r = await f.inOrg('acme', (trx) =>
          repo.openRun(trx, {
            sourceDocumentId: d,
            contentHash: hashOf(1),
            changedAt: T0,
            queue: 'changed',
            trigger: null,
            jobCreatedAt: T0,
          }),
        );
        runs.push(r!.runId);
      }
      const granted = await Promise.all(
        runs.map((r) =>
          withOrganisation(f.db, f.orgId('acme'), (trx) =>
            repo.reserve(trx, { runId: r, batchIndex: 0, size: 7, cap: 100, day: TODAY }),
          ),
        ),
      );
      expect(granted.reduce((a, b) => a + b, 0)).toBe(100);
      expect(await used()).toBe(100);
    });
  });

  describe('sightings and strength (BR7.1, BR7.3)', () => {
    it('counts one sighting per source per subject, and recomputes on removal of the source', async () => {
      const item = await f.item('acme');
      const second = await f.doc();
      const sight = (d: string) =>
        f.inOrg('acme', (trx) =>
          repo.addSighting(trx, {
            subjectKind: 'item',
            subjectId: item.itemId,
            sourceDocumentId: d,
            statementId: null,
            excerpt: 'Generated excerpt.',
            afterRejection: false,
          }),
        );
      await sight(doc);
      await sight(doc);
      await sight(second);
      const strength = async () =>
        (await f.su(`SELECT places_seen FROM item_strength WHERE item_id = $1`, [item.itemId]))
          .rows[0]?.places_seen;
      expect(await strength()).toBe(2);
      const { rows } = await f.su(
        `SELECT connection_id FROM source_documents WHERE source_document_id = $1`,
        [doc],
      );
      await f.inOrg('acme', (trx) =>
        repo.removeConnectionSightings(trx, rows[0]!.connection_id as string),
      );
      expect(await strength()).toBe(0);
    });

    it('counts after-rejection sightings by distinct source', async () => {
      const rejected = await f.extracted('acme', { status: 'rejected' });
      const add = (d: string) =>
        f.inOrg('acme', (trx) =>
          repo.addSighting(trx, {
            subjectKind: 'proposal',
            subjectId: rejected,
            sourceDocumentId: d,
            statementId: null,
            excerpt: null,
            afterRejection: true,
          }),
        );
      expect(await add(doc)).toEqual({ afterRejectionSources: 1 });
      expect(await add(doc)).toEqual({ afterRejectionSources: 1 });
      expect(await add(await f.doc())).toEqual({ afterRejectionSources: 2 });
    });
  });

  describe('nearby proposals (BR4.2)', () => {
    it('lists the 10 most recent extracted proposals for a target in the open, changes-requested, out-of-date or rejected states', async () => {
      const item = await f.item('acme');
      const ids: string[] = [];
      for (let i = 0; i < 11; i++)
        ids.push(await f.extracted('acme', { item, updatedAt: later(i * 1000) }));
      await f.extracted('acme', { item, status: 'approved', updatedAt: later(60_000) });
      await f.extracted('acme', { item, status: 'withdrawn', updatedAt: later(60_000) });
      const creating = await f.extracted('acme', { status: 'rejected' });
      const nearItem = await f.inOrg('acme', (trx) => repo.nearby(trx, item.itemId));
      expect(nearItem.map((p) => p.proposalId)).toEqual(ids.slice(1).reverse());
      const nearNew = await f.inOrg('acme', (trx) => repo.nearby(trx, 'new'));
      // Other tests' extracted create proposals are in the same database: newest first, this one leads.
      expect(nearNew[0]).toMatchObject({ proposalId: creating, status: 'rejected' });
      expect(nearNew.every((p) => p.status !== 'approved' && p.status !== 'withdrawn')).toBe(true);
    });
  });
});

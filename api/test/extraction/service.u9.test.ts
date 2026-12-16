import { randomUUID } from 'node:crypto';
import type PgBoss from 'pg-boss';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/access/principal.ts';
import { decide } from '../../src/domain/decide.ts';
import { etagOf } from '../../src/domain/etag.ts';
import { propose } from '../../src/domain/propose.ts';
import { createExtraction, type Extraction } from '../../src/extraction/index.ts';
import { createJobQueue, startBoss } from '../../src/jobs/job-queue.ts';
import { createTestQueue } from '../../../test/fixtures.ts';
import { hashOf, u9Fixture, type U9Fixture } from './setup.ts';

/**
 * U9 plan Step 14: the extraction service (BR5.1 to BR5.3, BR6.1, BR6.2, BR6.4, BR6.6, BR7.4,
 * BR2.3; reliability design, Hourly backlog check).
 */
describe('extraction service', () => {
  let f: U9Fixture;
  let boss: PgBoss;
  let x: Extraction;
  let acme: string;
  let extractor: Principal;
  const notices: { recipientId: string; kind: string; subjectRef: string }[] = [];

  beforeAll(async () => {
    f = await u9Fixture();
    for (const type of ['content.changed', 'content.backfill', 'proposal.reassess'])
      await createTestQueue(f.t, type);
    boss = await startBoss(f.t.url('ce_api'), 2);
    x = createExtraction({
      db: f.db,
      queue: createJobQueue(boss),
      notify: {
        notify: async (_trx, recipientId, kind, subjectRef) => {
          notices.push({ recipientId, kind, subjectRef });
          return randomUUID();
        },
      },
    });
    acme = f.orgId('acme');
    extractor = await f.extractor('acme');
  });
  afterAll(async () => {
    await boss?.stop({ graceful: false, wait: true });
    await f.close();
  });
  beforeEach(async () => {
    await f.resetExtraction();
    await f.su(`DELETE FROM pgboss.job WHERE name IN ('content.changed', 'content.backfill')`);
    notices.length = 0;
  });

  /** A reading run of a fresh document, its lease held. */
  async function reading(o: { title?: string; url?: string | null } = {}) {
    const doc = await f.doc('acme', o);
    const run = await x.openRun(acme, {
      sourceDocumentId: doc,
      contentHash: hashOf(1),
      changedAt: new Date(),
      queue: 'changed',
      trigger: 'push',
      jobCreatedAt: new Date(),
    });
    expect(await x.claim(acme, run.runId)).toMatchObject({ outcome: 'claimed' });
    return { doc, runId: run.runId };
  }

  describe('acting on a matched subject (WF2)', () => {
    it('joins a waiting proposal with a sighting, leaving its changes and revision alone (BR5.2)', async () => {
      const p = await f.extracted('acme', { status: 'changes-requested' });
      const before = (
        await f.su(`SELECT changes, revision FROM proposals WHERE proposal_id = $1`, [p])
      ).rows[0];
      const { runId } = await reading();
      expect(
        await x.sight(acme, runId, {
          subjectKind: 'proposal',
          subjectId: p,
          excerpt: 'Generated.',
        }),
      ).toEqual({ outcome: 'sighted-open-proposal', subjectId: p });
      expect(
        (await f.su(`SELECT changes, revision FROM proposals WHERE proposal_id = $1`, [p])).rows[0],
      ).toEqual(before);
      expect(
        (await f.su(`SELECT count(*)::int AS n FROM sightings WHERE subject_id = $1`, [p])).rows[0],
      ).toEqual({ n: 1 });
    });

    it('sights the resulting item instead when the proposal was approved meanwhile (BR5.2)', async () => {
      const item = (await f.item('acme')).itemId;
      const p = await f.extracted('acme', { item: await f.current(item), status: 'approved' });
      const { runId } = await reading();
      expect(
        await x.sight(acme, runId, { subjectKind: 'proposal', subjectId: p, excerpt: null }),
      ).toEqual({ outcome: 'sighted-item', subjectId: item });
      expect(
        (await f.su(`SELECT places_seen FROM item_strength WHERE item_id = $1`, [item])).rows[0],
      ).toEqual({ places_seen: 1 });
    });

    it('answers raise for a proposal withdrawn meanwhile', async () => {
      const p = await f.extracted('acme', { status: 'withdrawn' });
      const { runId } = await reading();
      expect(
        await x.sight(acme, runId, { subjectKind: 'proposal', subjectId: p, excerpt: null }),
      ).toEqual({ outcome: 'raise' });
    });

    it('re-raises a rejected change at the 2nd new source, carrying every sighting source (BR5.3)', async () => {
      const p = await f.extracted('acme', { status: 'rejected', title: 'Two approvals' });
      const first = await reading({ title: 'Minutes 1', url: 'https://docs.example/1' });
      expect(
        await x.sight(acme, first.runId, {
          subjectKind: 'proposal',
          subjectId: p,
          excerpt: 'One.',
        }),
      ).toEqual({ outcome: 'sighted-rejected-proposal', subjectId: p });
      const second = await reading({ title: 'Minutes 2', url: null });
      const answer = await x.sight(acme, second.runId, {
        subjectKind: 'proposal',
        subjectId: p,
        excerpt: 'Two.',
      });
      expect(answer).toMatchObject({
        outcome: 're-raise',
        reRaisedFrom: p,
        changes: { title: 'Two approvals', content: 'Generated rule text.' },
        sources: [
          { title: 'Minutes 1', url: 'https://docs.example/1', excerpt: 'One.' },
          { title: 'Minutes 2', excerpt: 'Two.' },
        ],
      });
    });

    it('refuses a subject that is not an extracted proposal with extraction-conflict', async () => {
      const { proposalId } = await f.proposal('acme', {
        changes: { title: 'By a person', content: 'x' },
      });
      const { runId } = await reading();
      await expect(
        x.sight(acme, runId, { subjectKind: 'proposal', subjectId: proposalId, excerpt: null }),
      ).rejects.toMatchObject({ code: 'extraction-conflict' });
    });
  });

  describe('raising through U6 as the extraction account (BR6.1, BR6.2, BR6.4, BR6.6, SC3)', () => {
    const create = (o: { unsure?: boolean; reRaisedFrom?: string } = {}) => ({
      kind: 'create',
      reason: 'Found in a source document.',
      changes: {
        title: `Rule ${randomUUID()}`,
        type: 'business-rule-or-policy',
        content: 'Two approvals over 1000.',
        sources: [
          {
            title: 'Minutes',
            url: 'https://docs.example/m',
            excerpt: 'Two approvals over 1000 are needed.',
          },
        ],
      },
      ...o,
    });

    it('stores origin extraction, the excerpt on each source, unsure and reRaisedFrom', async () => {
      const rejected = await f.extracted('acme', { status: 'rejected' });
      const p = await propose(f.db, extractor, create({ unsure: true, reRaisedFrom: rejected }), {
        idempotencyKey: randomUUID(),
        channel: 'web',
      });
      expect(p).toMatchObject({ origin: 'extraction', unsure: true, reRaisedFrom: rejected });
      expect(p.changes.sources).toEqual([
        {
          title: 'Minutes',
          url: 'https://docs.example/m',
          excerpt: 'Two approvals over 1000 are needed.',
        },
      ]);
    });

    it('refuses unsure or reRaisedFrom from anyone else with forbidden', async () => {
      const admin: Principal = {
        kind: 'user',
        id: f.s.acme.ownerId,
        role: 'Admin',
        organisationId: acme,
      };
      await expect(
        propose(f.db, admin, create({ unsure: true }), {
          idempotencyKey: randomUUID(),
          channel: 'web',
        }),
      ).rejects.toMatchObject({ code: 'forbidden' });
    });

    it('refuses reRaisedFrom naming a proposal that is not a rejected extracted one', async () => {
      const open = await f.extracted('acme', { status: 'open' });
      await expect(
        propose(f.db, extractor, create({ reRaisedFrom: open }), {
          idempotencyKey: randomUUID(),
          channel: 'web',
        }),
      ).rejects.toMatchObject({ code: 'extraction-conflict' });
    });

    it('refuses an excerpt over 1,000 characters', async () => {
      const body = create();
      body.changes.sources[0]!.excerpt = 'x'.repeat(1001);
      await expect(
        propose(f.db, extractor, body, { idempotencyKey: randomUUID(), channel: 'web' }),
      ).rejects.toMatchObject({ code: 'validation-failed' });
    });
  });

  describe('the U6 apply hook (BR7.4)', () => {
    it("moves an approved extracted proposal's source and sightings to the item", async () => {
      const { doc, runId } = await reading();
      const p = await propose(
        f.db,
        extractor,
        {
          kind: 'create',
          reason: 'Found in a source document.',
          changes: {
            title: `Rule ${randomUUID()}`,
            type: 'business-rule-or-policy',
            content: 'Two approvals over 1000.',
            owners: [{ kind: 'user', ref_id: f.s.acme.ownerId }],
          },
        },
        { idempotencyKey: randomUUID(), channel: 'web' },
      );
      await x.recordBatch(acme, runId, {
        batchIndex: 0,
        passageHashes: ['p1'],
        statements: [
          {
            fingerprint: 'fp-apply',
            confidence: 'high',
            match: 'new-item',
            targetItemId: null,
            outcome: 'proposed',
            proposalId: p.proposalId,
            excerpt: 'Two approvals.',
            passageStart: 0,
            passageEnd: 10,
          },
        ],
      });
      const other = await reading();
      await x.sight(acme, other.runId, {
        subjectKind: 'proposal',
        subjectId: p.proposalId,
        excerpt: 'Again.',
      });
      const owner: Principal = {
        kind: 'user',
        id: f.s.acme.ownerId,
        role: 'Admin',
        organisationId: acme,
      };
      const decided = await decide(f.db, owner, {
        proposalId: p.proposalId,
        outcome: 'approve',
        ifMatch: etagOf(p),
      });
      expect(decided.decision.outcome).toBe('approved');
      const { rows } = await f.su(
        `SELECT source_document_id FROM sightings WHERE subject_kind = 'item' AND subject_id = $1 ORDER BY seen_at`,
        [p.itemId],
      );
      expect(rows.map((r) => r.source_document_id).sort()).toEqual([doc, other.doc].sort());
      expect(
        (await f.su(`SELECT places_seen FROM item_strength WHERE item_id = $1`, [p.itemId]))
          .rows[0],
      ).toEqual({ places_seen: 2 });
    });
  });

  describe('hourly backlog check (reliability design, BR2.3)', () => {
    const job = {
      jobId: 'extraction.backlog-check/1',
      type: 'extraction.backlog-check',
      version: 1,
      payload: {},
      attempts: 1,
      maxAttempts: 3,
      createdAt: new Date(),
      runAfter: new Date(),
    };
    const check = () => x.backlogCheck({ ...job, organisationId: acme });
    const runOf = async (runId: string) =>
      (await f.su(`SELECT status, resume_count FROM extraction_runs WHERE run_id = $1`, [runId]))
        .rows[0];

    it('puts a run stuck reading back to waiting and re-sends it with a resume key', async () => {
      const { doc, runId } = await reading();
      await f.su(
        `UPDATE extraction_runs SET heartbeat_at = now() - interval '16 minutes' WHERE run_id = $1`,
        [runId],
      );
      await check();
      expect(await runOf(runId)).toEqual({ status: 'waiting', resume_count: 1 });
      const { rows } = await f.su(`SELECT data FROM pgboss.job WHERE name = 'content.changed'`);
      expect(rows.map((r) => (r.data as { idempotencyKey: string }).idempotencyKey)).toEqual([
        `${doc}:${hashOf(1)}:resume-1`,
      ]);
    });

    it('leaves a stuck run whose job still has a retry pending', async () => {
      const { doc, runId } = await reading();
      await f.su(
        `UPDATE extraction_runs SET heartbeat_at = now() - interval '16 minutes' WHERE run_id = $1`,
        [runId],
      );
      await boss.send(
        'content.changed',
        { organisationId: acme, payload: { sourceDocumentId: doc, contentHash: hashOf(1) } },
        { retryLimit: 2 },
      );
      await f.su(`UPDATE pgboss.job SET state = 'retry' WHERE name = 'content.changed'`);
      await check();
      expect(await runOf(runId)).toEqual({ status: 'reading', resume_count: 0 });
    });

    it('re-sends a waiting run whose job was dead-lettered', async () => {
      const doc = await f.doc();
      const run = await x.openRun(acme, {
        sourceDocumentId: doc,
        contentHash: hashOf(1),
        changedAt: new Date(),
        queue: 'backfill',
        trigger: 'first-run',
        jobCreatedAt: new Date(),
      });
      await check();
      expect(await runOf(run.runId)).toEqual({ status: 'waiting', resume_count: 1 });
      const { rows } = await f.su(
        `SELECT priority FROM pgboss.job WHERE name = 'content.backfill'`,
      );
      expect(rows).toHaveLength(1);
    });

    it('notifies Admins about content waiting over 24 hours, and purges usage over 35 days', async () => {
      const doc = await f.doc();
      const run = await x.openRun(acme, {
        sourceDocumentId: doc,
        contentHash: hashOf(1),
        changedAt: new Date(),
        queue: 'changed',
        trigger: 'push',
        jobCreatedAt: new Date(),
      });
      await f.su(
        `UPDATE extraction_runs SET waiting_since = now() - interval '25 hours' WHERE run_id = $1`,
        [run.runId],
      );
      await f.su(
        `INSERT INTO extraction_usage (organisation_id, day, used) VALUES ($1, current_date - 36, 5), ($1, current_date - 34, 5)`,
        [acme],
      );
      await check();
      expect(notices).toContainEqual({
        recipientId: f.s.acme.ownerId,
        kind: 'extraction-waiting',
        subjectRef: `source-document:${doc}`,
      });
      const { rows } = await f.su(
        `SELECT count(*)::int AS n FROM extraction_usage WHERE organisation_id = $1`,
        [acme],
      );
      expect(rows[0]).toEqual({ n: 1 });
    });

    it('sends no notice when nothing has waited a day', async () => {
      await f.doc();
      await check();
      expect(notices).toEqual([]);
    });
  });
});

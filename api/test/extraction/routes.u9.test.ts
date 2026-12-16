import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SYSTEM_TOKENS, u8Api, type U8Api } from '../ingestion/harness.ts';
import type { OrgName } from '../u2-fixture.ts';
import { ensureExtractionAccount, hashOf, withU9 } from './setup.ts';

type F = U8Api & ReturnType<typeof withU9<U8Api>>;

/**
 * U9 plan Step 19: the internal `extraction` routes (BR6.7), the proposal, item and search fields
 * (BR3.1, BR5.3, BR7.1, BR7.2) and the Admin's extraction settings (SD2).
 */
describe('U9 routes', () => {
  let f: F;
  let admin: string;
  let contributor: { id: string; cookie: string };

  beforeAll(async () => {
    f = withU9(await u8Api({ garage: false }));
    admin = await f.ownerCookie('acme');
    contributor = await f.personCookie('acme', 'Contributor');
    await ensureExtractionAccount(f.su, f.orgId('acme'));
    await ensureExtractionAccount(f.su, f.orgId('globex'));
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetExtraction();
  });

  const internal = (
    method: 'GET' | 'POST',
    url: string,
    body?: object,
    o: { org?: OrgName; token?: string } = {},
  ) =>
    f.call({
      method,
      url,
      host: 'api',
      token: o.token ?? SYSTEM_TOKENS.worker,
      headers: { 'x-organisation-id': f.orgId(o.org ?? 'acme') },
      ...(body ? { body } : {}),
    });
  const open = async (doc: string, org: OrgName = 'acme') => {
    const res = await internal(
      'POST',
      '/internal/extraction/runs',
      {
        sourceDocumentId: doc,
        contentHash: hashOf(1),
        changedAt: new Date().toISOString(),
        queue: 'changed',
        trigger: 'push',
        jobCreatedAt: new Date().toISOString(),
      },
      { org },
    );
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as { runId: string; status: string; waitingSince: string };
  };
  const reading = async (doc: string) => {
    const run = await open(doc);
    const claim = await internal('POST', `/internal/extraction/runs/${run.runId}/claim`, {});
    expect(claim.json()).toMatchObject({ outcome: 'claimed' });
    return run.runId;
  };

  describe('internal routes (BR6.7)', () => {
    it('opens a run with its waiting time and the document, and claims it', async () => {
      const doc = await f.doc('acme', { title: 'Minutes', url: 'https://docs.example/m' });
      const run = await open(doc);
      expect(run).toMatchObject({ status: 'waiting', waitingSince: expect.any(String) });
      expect((run as unknown as { document: object }).document).toEqual({
        title: 'Minutes',
        url: 'https://docs.example/m',
        ownerUserId: null,
      });
      const passages = await internal(
        'GET',
        `/internal/extraction/source-documents/${doc}/read-passages`,
      );
      expect(passages.json()).toEqual({ passageHashes: [] });
    });

    it('refuses without the worker credential, and on the public address', async () => {
      const doc = await f.doc();
      const wrong = await internal('POST', '/internal/extraction/runs', {}, { token: 'nope' });
      expect(wrong.statusCode).toBe(401);
      const outside = await f.call({
        method: 'GET',
        url: `/internal/extraction/source-documents/${doc}/read-passages`,
        cookie: admin,
      });
      expect(outside.statusCode).toBe(404);
    });

    it('refuses unknown fields with 422', async () => {
      const doc = await f.doc();
      const res = await internal('POST', '/internal/extraction/runs', {
        sourceDocumentId: doc,
        contentHash: hashOf(1),
        changedAt: new Date().toISOString(),
        queue: 'changed',
        trigger: 'push',
        jobCreatedAt: new Date().toISOString(),
        extra: 'field',
      });
      expect(res.statusCode).toBe(422);
      const runId = await reading(doc);
      const batch = await internal('POST', `/internal/extraction/runs/${runId}/batches`, {
        batchIndex: 0,
        passageHashes: ['h0'],
        statements: [],
        sneaky: true,
      });
      expect(batch.statusCode).toBe(422);
    });

    it("answers 404 for another organisation's run or document", async () => {
      const doc = await f.doc('acme');
      const runId = await reading(doc);
      const asGlobex = { org: 'globex' as const };
      for (const [method, url, body] of [
        ['POST', `/internal/extraction/runs/${runId}/claim`, {}],
        ['POST', `/internal/extraction/runs/${runId}/finish`, { end: 'done' }],
        [
          'POST',
          `/internal/extraction/runs/${runId}/batches`,
          { batchIndex: 0, passageHashes: [], statements: [] },
        ],
        ['GET', `/internal/extraction/source-documents/${doc}/read-passages`, undefined],
      ] as const) {
        const res = await internal(method, url, body, asGlobex);
        expect(res.statusCode, `${method} ${url}`).toBe(404);
      }
      const opened = await internal(
        'POST',
        '/internal/extraction/runs',
        {
          sourceDocumentId: doc,
          contentHash: hashOf(1),
          changedAt: new Date().toISOString(),
          queue: 'changed',
          trigger: null,
          jobCreatedAt: new Date().toISOString(),
        },
        asGlobex,
      );
      expect(opened.statusCode).toBe(404);
    });

    it('answers 409 to a finish from a wrong state and to a batch after a lost lease', async () => {
      const doc = await f.doc();
      const run = await open(doc);
      const early = await internal('POST', `/internal/extraction/runs/${run.runId}/finish`, {
        end: 'done',
      });
      expect(early.statusCode).toBe(409);
      expect(early.json()).toMatchObject({ code: 'extraction-conflict' });
      await internal('POST', `/internal/extraction/runs/${run.runId}/claim`, {});
      await f.su(
        `UPDATE extraction_documents SET locked_until = now() - interval '1 minute' WHERE source_document_id = $1`,
        [doc],
      );
      const late = await internal('POST', `/internal/extraction/runs/${run.runId}/batches`, {
        batchIndex: 0,
        passageHashes: ['h0'],
        statements: [],
      });
      expect(late.statusCode).toBe(409);
      expect(late.json()).toMatchObject({ code: 'lease-lost' });
    });

    it('records a batch, a sighting and the nearby proposals, then finishes done', async () => {
      const item = await f.item('acme', { title: 'Refunds' });
      const doc = await f.doc();
      const runId = await reading(doc);
      const reserve = await internal('POST', `/internal/extraction/runs/${runId}/reservations`, {
        batchIndex: 0,
        size: 1,
      });
      expect(reserve.json()).toMatchObject({ granted: 1 });
      const seen = await internal('POST', '/internal/extraction/sightings', {
        runId,
        subjectKind: 'item',
        subjectId: item.itemId,
        excerpt: 'Refunds need two approvals.',
      });
      expect(seen.json()).toEqual({ outcome: 'sighted-item', subjectId: item.itemId });
      const batch = await internal('POST', `/internal/extraction/runs/${runId}/batches`, {
        batchIndex: 0,
        passageHashes: ['h0'],
        statements: [
          {
            fingerprint: 'f'.repeat(64),
            confidence: 'high',
            match: 'already-says',
            targetItemId: item.itemId,
            outcome: 'sighted-item',
            proposalId: null,
            excerpt: 'Refunds need two approvals.',
            passageStart: 0,
            passageEnd: 27,
          },
        ],
      });
      expect(batch.json()).toEqual({ batchesDone: 1 });
      const near = await internal(
        'GET',
        `/internal/extraction/proposals/nearby?targetItemId=new&fingerprint=${'f'.repeat(64)}`,
      );
      expect(near.statusCode).toBe(200);
      expect(near.json()).toEqual({ exact: { kind: 'item', itemId: item.itemId }, proposals: [] });
      expect(
        (await internal('GET', '/internal/extraction/proposals/nearby?targetItemId=bad'))
          .statusCode,
      ).toBe(422);
      const done = await internal('POST', `/internal/extraction/runs/${runId}/finish`, {
        end: 'done',
      });
      expect(done.json()).toEqual({ status: 'done' });
    });
  });

  describe('proposal fields (BR3.1, BR5.3, BR7.1)', () => {
    it('refuses unsure or reRaisedFrom from anyone but the extraction account with 403', async () => {
      for (const extra of [{ unsure: true }, { reRaisedFrom: randomUUID() }]) {
        const res = await f.call({
          method: 'POST',
          url: '/v1/proposals',
          cookie: contributor.cookie,
          headers: { 'idempotency-key': randomUUID() },
          body: {
            kind: 'create',
            reason: 'Needed',
            changes: {
              title: 'A rule',
              type: 'business-rule-or-policy',
              content: 'Text.',
              owners: [{ kind: 'user', ref_id: contributor.id }],
            },
            ...extra,
          },
        });
        expect(res.statusCode, JSON.stringify(extra)).toBe(403);
      }
    });

    it('shows unsure, reRaisedFrom and the sighting count to all, the sources only to Admins and parties', async () => {
      const owner = await f.personCookie('acme', 'Contributor');
      const item = await f.item('acme', { owners: [{ kind: 'user', ref_id: owner.id }] });
      const earlier = await f.extracted('acme', { status: 'rejected', item });
      const proposalId = await f.extracted('acme', { title: 'Seen twice', item });
      await f.su(`UPDATE proposals SET unsure = true, re_raised_from = $2 WHERE proposal_id = $1`, [
        proposalId,
        earlier,
      ]);
      const doc = await f.doc('acme', { title: 'Handbook', url: 'https://docs.example/h' });
      await f.su(
        `INSERT INTO sightings (organisation_id, subject_kind, subject_id, source_document_id, excerpt)
         VALUES ($1, 'proposal', $2, $3, 'Generated excerpt.')`,
        [f.orgId('acme'), proposalId, doc],
      );
      const read = async (cookie: string) => {
        const res = await f.call({ url: `/v1/proposals/${proposalId}`, cookie });
        expect(res.statusCode, res.body).toBe(200);
        return res.json();
      };
      const sightings = {
        count: 1,
        sources: [
          {
            title: 'Handbook',
            url: 'https://docs.example/h',
            excerpt: 'Generated excerpt.',
            seenAt: expect.any(String),
          },
        ],
      };
      const asAdmin = await read(admin);
      expect(asAdmin.proposal).toMatchObject({ unsure: true, reRaisedFrom: earlier });
      expect(asAdmin.sightings).toEqual(sightings);
      expect((await read(owner.cookie)).sightings).toEqual(sightings);
      expect((await read(contributor.cookie)).sightings).toEqual({ count: 1 });
    });
  });

  describe('item and search fields (BR7.1, BR7.2)', () => {
    it('shows placesSeen to all and sightings only to Admins and owners', async () => {
      const owner = await f.personCookie('acme', 'Contributor');
      const item = await f.item('acme', {
        title: 'Seen item',
        owners: [{ kind: 'user', ref_id: owner.id }],
      });
      const doc = await f.doc('acme', { title: 'Wiki' });
      await f.su(
        `INSERT INTO sightings (organisation_id, subject_kind, subject_id, source_document_id, excerpt)
         VALUES ($1, 'item', $2, $3, 'Generated excerpt.')`,
        [f.orgId('acme'), item.itemId, doc],
      );
      await f.su(
        `INSERT INTO item_strength (organisation_id, item_id, places_seen) VALUES ($1, $2, 1)`,
        [f.orgId('acme'), item.itemId],
      );
      const read = async (cookie: string) =>
        (await f.call({ url: `/v1/items/${item.itemId}`, cookie })).json();
      const expected = [
        { title: 'Wiki', url: null, excerpt: 'Generated excerpt.', seenAt: expect.any(String) },
      ];
      expect(await read(admin)).toMatchObject({ placesSeen: 1, sightings: expected });
      expect(await read(owner.cookie)).toMatchObject({ placesSeen: 1, sightings: expected });
      const other = await read(contributor.cookie);
      expect(other.placesSeen).toBe(1);
      expect(other.sightings).toBeUndefined();
    });

    it('ranks a seen item above an equal unseen one, and shows placesSeen in search', async () => {
      const word = `zorblax${randomUUID().slice(0, 8)}`;
      const a = await f.item('acme', { title: `${word} policy`, content: 'Same words.' });
      const b = await f.item('acme', { title: `${word} policy`, content: 'Same words.' });
      const [seen, unseen] = a.itemId < b.itemId ? [b, a] : [a, b];
      await f.su(
        `INSERT INTO item_strength (organisation_id, item_id, places_seen) VALUES ($1, $2, 3)`,
        [f.orgId('acme'), seen.itemId],
      );
      const res = await f.call({ url: `/v1/query/search?q=${word}`, cookie: admin });
      expect(res.statusCode).toBe(200);
      const results = res.json().results as { itemId: string; placesSeen: number }[];
      expect(results.map((r) => [r.itemId, r.placesSeen])).toEqual([
        [seen.itemId, 3],
        [unseen.itemId, 0],
      ]);
    });
  });

  describe('extraction settings (SD2)', () => {
    it('lets only an Admin read the status and read or change the cap, within 0 to 100,000', async () => {
      for (const [method, url, body] of [
        ['GET', '/v1/settings/ai/extraction-status', undefined],
        ['GET', '/v1/settings/ai/extraction', undefined],
        ['PUT', '/v1/settings/ai/extraction', { dailyPassageCap: 10 }],
      ] as const)
        expect(
          (await f.call({ method, url, cookie: contributor.cookie, ...(body ? { body } : {}) }))
            .statusCode,
          `${method} ${url}`,
        ).toBe(403);
      const status = await f.call({ url: '/v1/settings/ai/extraction-status', cookie: admin });
      expect(status.statusCode).toBe(200);
      expect(status.json()).toMatchObject({
        waiting: [],
        oldestWaitingSince: null,
        waitingOverDay: false,
        backfillLeft: 0,
        passagesToday: 0,
        dailyPassageCap: 2000,
      });
      for (const cap of [-1, 100_001])
        expect(
          (
            await f.call({
              method: 'PUT',
              url: '/v1/settings/ai/extraction',
              cookie: admin,
              body: { dailyPassageCap: cap },
            })
          ).statusCode,
          String(cap),
        ).toBe(422);
      const saved = await f.call({
        method: 'PUT',
        url: '/v1/settings/ai/extraction',
        cookie: admin,
        body: { dailyPassageCap: 500 },
      });
      expect(saved.statusCode).toBe(200);
      expect(saved.json()).toMatchObject({ dailyPassageCap: 500 });
      const read = await f.call({ url: '/v1/settings/ai/extraction', cookie: admin });
      expect(read.json()).toMatchObject({ dailyPassageCap: 500 });
    });
  });
});

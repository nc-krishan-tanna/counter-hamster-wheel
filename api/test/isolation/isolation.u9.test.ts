import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Job } from '../../src/jobs/job-queue.ts';
import { ensureExtractionAccount, hashOf, withU9 } from '../extraction/setup.ts';
import { SYSTEM_TOKENS, u8Api, type U8Api } from '../ingestion/harness.ts';

/**
 * U9 NFR14.1, BR6.7 (security design, Isolation): organisation B (Globex), through every U9 route,
 * internal route, job type and table, never reads or changes organisation A's (Acme) runs,
 * statements, sightings, strength, usage or settings. Test names are literal: scripts/
 * check-isolation.ts reads them from this file's text (NFR14.3).
 */
describe('U9 organisations kept apart', () => {
  let f: U8Api & ReturnType<typeof withU9<U8Api>>;
  let globex: string;
  let doc: string;
  let runId: string;
  let item: string;
  let proposal: string;
  let before: unknown;

  const acme = () => f.orgId('acme');
  const globexId = () => f.orgId('globex');
  const internal = (method: 'GET' | 'POST', url: string, body?: object, org = globexId()) =>
    f.call({
      method,
      url,
      host: 'api',
      token: SYSTEM_TOKENS.worker,
      headers: { 'x-organisation-id': org },
      ...(body ? { body } : {}),
    });
  const snapshot = async () =>
    (
      await f.su(
        `SELECT (SELECT json_agg(r ORDER BY run_id)::text FROM extraction_runs r WHERE organisation_id = $1) AS runs,
                (SELECT json_agg(d ORDER BY source_document_id)::text FROM extraction_documents d WHERE organisation_id = $1) AS docs,
                (SELECT count(*) FROM read_passages WHERE organisation_id = $1) AS read,
                (SELECT count(*) FROM extraction_statements WHERE organisation_id = $1) AS statements,
                (SELECT json_agg(s ORDER BY sighting_id)::text FROM sightings s WHERE organisation_id = $1) AS sightings,
                (SELECT json_agg(i ORDER BY item_id)::text FROM item_strength i WHERE organisation_id = $1) AS strength,
                (SELECT json_agg(u ORDER BY day)::text FROM extraction_usage u WHERE organisation_id = $1) AS usage,
                (SELECT json_agg(x)::text FROM extraction_settings x WHERE organisation_id = $1) AS settings,
                (SELECT json_agg(p ORDER BY proposal_id)::text FROM proposals p WHERE organisation_id = $1) AS proposals`,
        [acme()],
      )
    ).rows[0];
  /** B on A's ids: refused with 404 or 409. */
  const refused = (a: { statusCode: number }) => expect([404, 409]).toContain(a.statusCode);

  beforeAll(async () => {
    f = withU9(await u8Api({ garage: false }));
    await f.resetExtraction();
    await ensureExtractionAccount(f.su, acme());
    await ensureExtractionAccount(f.su, globexId());
    globex = await f.ownerCookie('globex');
    doc = await f.doc('acme');
    item = (await f.item('acme')).itemId;
    proposal = await f.extracted('acme', {});
    const opened = await internal(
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
      acme(),
    );
    runId = (opened.json() as { runId: string }).runId;
    await internal('POST', `/internal/extraction/runs/${runId}/claim`, {}, acme());
    await f.su(
      `INSERT INTO sightings (organisation_id, subject_kind, subject_id, source_document_id) VALUES ($1, 'item', $2, $3)`,
      [acme(), item, doc],
    );
    await f.su(
      `INSERT INTO read_passages (organisation_id, source_document_id, passage_hash) VALUES ($1, $2, 'h0')`,
      [acme(), doc],
    );
    await f.su(
      `INSERT INTO extraction_statements (organisation_id, run_id, fingerprint, confidence, outcome, passage_start, passage_end)
       VALUES ($1, $2, $3, 'high', 'sighted-item', 0, 1)`,
      [acme(), runId, 'f'.repeat(64)],
    );
    await f.su(
      `INSERT INTO item_strength (organisation_id, item_id, places_seen) VALUES ($1, $2, 1)`,
      [acme(), item],
    );
    await f.su(
      `INSERT INTO extraction_usage (organisation_id, day, used) VALUES ($1, current_date, 1)`,
      [acme()],
    );
    await f.su(
      `INSERT INTO extraction_settings (organisation_id, daily_passage_cap) VALUES ($1, 1234)`,
      [acme()],
    );
  });
  beforeEach(async () => {
    before = await snapshot();
  });
  afterAll(() => f.close());

  for (const [name, method, path, body] of [
    [
      'isolation: POST /internal/extraction/runs',
      'POST',
      '/internal/extraction/runs',
      {
        sourceDocumentId: ':d',
        contentHash: hashOf(1),
        changedAt: '2026-12-15T10:00:00.000Z',
        queue: 'changed',
        trigger: 'push',
        jobCreatedAt: '2026-12-15T10:00:00.000Z',
      },
    ],
    [
      'isolation: POST /internal/extraction/runs/{runId}/claim',
      'POST',
      '/internal/extraction/runs/:r/claim',
      {},
    ],
    [
      'isolation: POST /internal/extraction/runs/{runId}/renew',
      'POST',
      '/internal/extraction/runs/:r/renew',
      {},
    ],
    [
      'isolation: POST /internal/extraction/runs/{runId}/reservations',
      'POST',
      '/internal/extraction/runs/:r/reservations',
      { batchIndex: 0, size: 1 },
    ],
    [
      'isolation: POST /internal/extraction/runs/{runId}/pause',
      'POST',
      '/internal/extraction/runs/:r/pause',
      { reason: 'timeout' },
    ],
    [
      'isolation: POST /internal/extraction/runs/{runId}/batches',
      'POST',
      '/internal/extraction/runs/:r/batches',
      { batchIndex: 0, passageHashes: ['h1'], statements: [] },
    ],
    [
      'isolation: POST /internal/extraction/runs/{runId}/finish',
      'POST',
      '/internal/extraction/runs/:r/finish',
      { end: 'done' },
    ],
    [
      'isolation: GET /internal/extraction/source-documents/{sourceDocumentId}/read-passages',
      'GET',
      '/internal/extraction/source-documents/:d/read-passages',
    ],
    [
      'isolation: POST /internal/extraction/sightings',
      'POST',
      '/internal/extraction/sightings',
      { runId: ':r', subjectKind: 'item', subjectId: ':i', excerpt: null },
    ],
  ] as const satisfies readonly (readonly [string, string, string, object?])[])
    it(name, async () => {
      const fill = (s: string) => s.replace(':r', runId).replace(':d', doc).replace(':i', item);
      const filled = body ? JSON.parse(fill(JSON.stringify(body))) : undefined;
      refused(await internal(method, fill(path), filled));
      expect(await snapshot()).toEqual(before);
    });

  it('isolation: GET /internal/extraction/proposals/nearby', async () => {
    const res = await internal(
      'GET',
      `/internal/extraction/proposals/nearby?targetItemId=new&fingerprint=${'f'.repeat(64)}`,
    );
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.json())).not.toContain(item);
    expect(JSON.stringify(res.json())).not.toContain(proposal);
    expect(await snapshot()).toEqual(before);
  });

  it('isolation: GET /v1/settings/ai/extraction-status', async () => {
    const res = await f.call({
      url: '/v1/settings/ai/extraction-status',
      org: 'globex',
      cookie: globex,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ passagesToday: 0, dailyPassageCap: 2000 });
  });

  it('isolation: GET /v1/settings/ai/extraction', async () => {
    const res = await f.call({ url: '/v1/settings/ai/extraction', org: 'globex', cookie: globex });
    expect(res.json()).toMatchObject({ dailyPassageCap: 2000 });
  });

  it('isolation: PUT /v1/settings/ai/extraction', async () => {
    const res = await f.call({
      method: 'PUT',
      url: '/v1/settings/ai/extraction',
      org: 'globex',
      cookie: globex,
      body: { dailyPassageCap: 7 },
    });
    expect(res.statusCode).toBe(200);
    expect(await snapshot()).toEqual(before);
  });

  // Worker job types: the handler's first call is `POST /internal/extraction/runs` for the job's
  // organisation (B), so A's document is refused before anything is read or written.
  for (const name of ['isolation: job content.backfill'] as const)
    it(name, async () => {
      refused(
        await internal('POST', '/internal/extraction/runs', {
          sourceDocumentId: doc,
          contentHash: hashOf(1),
          changedAt: '2026-12-15T10:00:00.000Z',
          queue: 'backfill',
          trigger: 'first-run',
          jobCreatedAt: '2026-12-15T10:00:00.000Z',
        }),
      );
      expect(await snapshot()).toEqual(before);
    });

  it('isolation: job extraction.backlog-check', async () => {
    const job: Job = {
      jobId: `extraction.backlog-check/${randomUUID()}`,
      organisationId: globexId(),
      type: 'extraction.backlog-check',
      version: 1,
      payload: {},
      attempts: 1,
      maxAttempts: 3,
      createdAt: new Date(),
      runAfter: new Date(),
    };
    await f.su(
      `UPDATE extraction_runs SET heartbeat_at = now() - interval '1 hour' WHERE run_id = $1`,
      [runId],
    );
    const stale = await snapshot();
    await f.app.extraction.backlogCheck(job);
    expect(await snapshot()).toEqual(stale);
  });

  for (const [name, table] of [
    ['isolation: table extraction_documents', 'extraction_documents'],
    ['isolation: table extraction_runs', 'extraction_runs'],
    ['isolation: table read_passages', 'read_passages'],
    ['isolation: table extraction_statements', 'extraction_statements'],
    ['isolation: table sightings', 'sightings'],
    ['isolation: table item_strength', 'item_strength'],
    ['isolation: table extraction_usage', 'extraction_usage'],
    ['isolation: table extraction_settings', 'extraction_settings'],
  ] as const)
    it(name, async () => {
      const client = await f.t.pool('ce_api').connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.organisation_id', $1, true)", [globexId()]);
        const ofA = `WHERE organisation_id = '${acme()}'`;
        expect((await client.query(`SELECT 1 FROM ${table} ${ofA}`)).rows).toEqual([]);
        expect(
          (await client.query(`UPDATE ${table} SET organisation_id = organisation_id ${ofA}`))
            .rowCount,
        ).toBe(0);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
      const { rows } = await f.su(
        `SELECT count(*)::int AS n FROM ${table} WHERE organisation_id = $1`,
        [acme()],
      );
      expect(rows[0]!.n).toBeGreaterThan(0);
    });
});

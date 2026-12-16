import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { insertApprovedItem, seedOrganisations, type Seeded } from '../../test/fixtures.ts';

const TABLES = [
  'extraction_documents',
  'extraction_runs',
  'read_passages',
  'extraction_statements',
  'sightings',
  'item_strength',
  'extraction_usage',
  'extraction_settings',
];
const HASH = 'a'.repeat(64);

/**
 * U9 entities.md (ExtractionRun, ExtractionDocument, ReadPassage, Statement, Sighting,
 * ItemStrength, ExtractionMark), SD2, SD4, NFR10.2, NFR14.1; plan Step 6.
 */
describe('U9 extraction tables', () => {
  let t: TestDb;
  let s: Seeded;
  let doc: string;
  let run: string;
  let statement: string;
  let item: string;
  let proposal: string;

  const m = (text: string, params: unknown[] = []) => t.pool('ce_migrate').query(text, params);

  /** A source document of acme's upload connection, inserted as the owning role. */
  async function sourceDocument() {
    const { rows } = await m(
      `INSERT INTO source_documents (organisation_id, connection_id, external_id, kind, title, source_timestamp, status)
       SELECT organisation_id, connection_id, $2, 'document', 'Generated', now(), 'active'
         FROM connections WHERE organisation_id = $1 AND kind_id = 'upload'
       RETURNING source_document_id`,
      [s.acme.organisationId, `ext-${randomUUID()}`],
    );
    return rows[0]!.source_document_id as string;
  }

  /** One row in each of the eight tables for `doc`. */
  async function fill(sourceDocumentId: string) {
    const a = s.acme.organisationId;
    await m(
      `INSERT INTO extraction_documents (organisation_id, source_document_id, newest_content_hash, newest_changed_at)
       VALUES ($1, $2, $3, now())`,
      [a, sourceDocumentId, HASH],
    );
    const r = await m(
      `INSERT INTO extraction_runs (organisation_id, source_document_id, content_hash, status, queue, trigger, changed_at, waiting_since, queued_at)
       VALUES ($1, $2, $3, 'waiting', 'changed', 'push', now(), now(), now()) RETURNING run_id`,
      [a, sourceDocumentId, HASH],
    );
    const runId = r.rows[0]!.run_id as string;
    await m(
      `INSERT INTO read_passages (organisation_id, source_document_id, passage_hash) VALUES ($1, $2, 'p1')`,
      [a, sourceDocumentId],
    );
    const st = await m(
      `INSERT INTO extraction_statements (organisation_id, run_id, fingerprint, confidence, outcome, passage_start, passage_end)
       VALUES ($1, $2, 'fp', 'high', 'proposed', 0, 10) RETURNING statement_id`,
      [a, runId],
    );
    await m(
      `INSERT INTO sightings (organisation_id, subject_kind, subject_id, source_document_id, seen_at)
       VALUES ($1, 'item', $2, $3, now())`,
      [a, item, sourceDocumentId],
    );
    return { runId, statementId: st.rows[0]!.statement_id as string };
  }

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    const fixture = await insertApprovedItem(t, s.acme);
    item = fixture.itemId;
    proposal = fixture.proposalId;
    doc = await sourceDocument();
    ({ runId: run, statementId: statement } = await fill(doc));
    const a = s.acme.organisationId;
    await m(
      `INSERT INTO item_strength (organisation_id, item_id, places_seen) VALUES ($1, $2, 1)`,
      [a, item],
    );
    await m(
      `INSERT INTO extraction_usage (organisation_id, day, used) VALUES ($1, current_date, 5)`,
      [a],
    );
    await m(
      `INSERT INTO extraction_settings (organisation_id, daily_passage_cap, updated_by, updated_at) VALUES ($1, 2000, $2, now())`,
      [a, s.acme.ownerId],
    );
  });
  afterAll(() => t.close());

  async function asRole(
    role: 'ce_api' | 'ce_worker',
    organisationId: string,
    text: string,
    params: unknown[] = [],
  ) {
    const client = await t.pool(role).connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [organisationId]);
      return await client.query(text, params);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  it.each(TABLES)('%s exists with row-level security on', async (table) => {
    const { rows } = await t
      .pool('superuser')
      .query(`SELECT rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = $1`, [
        table,
      ]);
    expect(rows).toEqual([{ rowsecurity: true }]);
  });

  it.each(TABLES)(
    'lets acme read its %s rows as ce_api, and hides them from globex, refusing its update and delete',
    async (table) => {
      const a = s.acme.organisationId;
      const b = s.globex.organisationId;
      expect((await asRole('ce_api', a, `SELECT 1 FROM ${table}`)).rowCount).toBeGreaterThan(0);
      expect((await asRole('ce_api', b, `SELECT 1 FROM ${table}`)).rows).toEqual([]);
      expect((await asRole('ce_api', b, `DELETE FROM ${table}`)).rowCount).toBe(0);
      expect(
        (await asRole('ce_api', b, `UPDATE ${table} SET organisation_id = organisation_id`))
          .rowCount,
      ).toBe(0);
    },
  );

  it('refuses globex writing a run for acme', async () => {
    await expect(
      asRole(
        'ce_api',
        s.globex.organisationId,
        `INSERT INTO extraction_runs (organisation_id, source_document_id, content_hash, status, queue, changed_at, waiting_since, queued_at)
         VALUES ($1, $2, $3, 'waiting', 'changed', now(), now(), now())`,
        [s.acme.organisationId, doc, 'b'.repeat(64)],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('gives ce_worker no access to any of the eight tables', async () => {
    for (const table of TABLES)
      await expect(
        asRole('ce_worker', s.acme.organisationId, `SELECT 1 FROM ${table}`),
      ).rejects.toMatchObject({ code: '42501' });
  });

  it('keeps one run per version, one statement per run and fingerprint, one sighting per source and subject', async () => {
    const a = s.acme.organisationId;
    await expect(
      m(
        `INSERT INTO extraction_runs (organisation_id, source_document_id, content_hash, status, queue, changed_at, waiting_since, queued_at)
         VALUES ($1, $2, $3, 'waiting', 'changed', now(), now(), now())`,
        [a, doc, HASH],
      ),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      m(
        `INSERT INTO extraction_statements (organisation_id, run_id, fingerprint, confidence, outcome, passage_start, passage_end)
         VALUES ($1, $2, 'fp', 'medium', 'proposed', 0, 1)`,
        [a, run],
      ),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      m(
        `INSERT INTO sightings (organisation_id, subject_kind, subject_id, source_document_id, statement_id, seen_at)
         VALUES ($1, 'item', $2, $3, $4, now())`,
        [a, item, doc, statement],
      ),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      m(
        `INSERT INTO read_passages (organisation_id, source_document_id, passage_hash) VALUES ($1, $2, 'p1')`,
        [a, doc],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('refuses a status, queue, confidence or outcome outside its list', async () => {
    const a = s.acme.organisationId;
    await expect(
      m(`UPDATE extraction_runs SET status = 'paused' WHERE run_id = $1`, [run]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      m(`UPDATE extraction_runs SET queue = 'other' WHERE run_id = $1`, [run]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      m(`UPDATE extraction_runs SET attempts = 4 WHERE run_id = $1`, [run]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      m(`UPDATE extraction_statements SET confidence = 'certain' WHERE organisation_id = $1`, [a]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      m(`UPDATE extraction_statements SET excerpt = repeat('x', 1001) WHERE organisation_id = $1`, [
        a,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it.each([-1, 100_001])('refuses a daily passage cap of %i', async (cap) => {
    await expect(
      m(`UPDATE extraction_settings SET daily_passage_cap = $2 WHERE organisation_id = $1`, [
        s.acme.organisationId,
        cap,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('defaults the cap to 2,000 and the run counters to 0', async () => {
    const other = await sourceDocument();
    const a = s.acme.organisationId;
    const r = await m(
      `INSERT INTO extraction_runs (organisation_id, source_document_id, content_hash, status, queue, changed_at, waiting_since, queued_at)
       VALUES ($1, $2, $3, 'waiting', 'backfill', now(), now(), now())
       RETURNING attempts, batches_done, passages_read, statements_found, ever_deferred, resume_count`,
      [a, other, HASH],
    );
    expect(r.rows[0]).toEqual({
      attempts: 0,
      batches_done: 0,
      passages_read: 0,
      statements_found: 0,
      ever_deferred: false,
      resume_count: 0,
    });
    await m(`DELETE FROM extraction_settings WHERE organisation_id = $1`, [
      s.globex.organisationId,
    ]);
    const set = await m(
      `INSERT INTO extraction_settings (organisation_id) VALUES ($1) RETURNING daily_passage_cap`,
      [s.globex.organisationId],
    );
    expect(set.rows[0]).toEqual({ daily_passage_cap: 2000 });
  });

  it('gives proposals unsure (default false) and a re_raised_from that must be a proposal', async () => {
    const { rows } = await m(
      `SELECT unsure, re_raised_from FROM proposals WHERE proposal_id = $1`,
      [proposal],
    );
    expect(rows[0]).toEqual({ unsure: false, re_raised_from: null });
    await expect(
      m(`UPDATE proposals SET re_raised_from = $2 WHERE proposal_id = $1`, [
        proposal,
        randomUUID(),
      ]),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it("deletes a source document's extraction record, runs, statements, read passages and sightings with it", async () => {
    const other = await sourceDocument();
    const { runId } = await fill(other);
    const count = async (table: string, where: string, id: string) =>
      (await m(`SELECT count(*)::int AS n FROM ${table} WHERE ${where} = $1`, [id])).rows[0]!.n;
    expect(await count('extraction_statements', 'run_id', runId)).toBe(1);
    await m(`DELETE FROM source_documents WHERE source_document_id = $1`, [other]);
    expect(await count('extraction_documents', 'source_document_id', other)).toBe(0);
    expect(await count('extraction_runs', 'source_document_id', other)).toBe(0);
    expect(await count('extraction_statements', 'run_id', runId)).toBe(0);
    expect(await count('read_passages', 'source_document_id', other)).toBe(0);
    expect(await count('sightings', 'source_document_id', other)).toBe(0);
  });
});

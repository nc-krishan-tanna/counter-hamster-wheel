import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testFixture } from '@ce/connectors/test-fixture/index';
import { freshDatabase, type TestDb } from '../../../test/postgres.ts';
import { seedOrganisations, type Seeded } from '../../../test/fixtures.ts';
import { multipart, SYSTEM_TOKENS, u8Api, type U8Api } from '../ingestion/harness.ts';

/**
 * NFR14.7 (U13 security design, Isolation): organisation B (Globex) on A's (Acme) export imports,
 * connection and export run: every route answers 404, 409 or a skip, and nothing of A's changes.
 */
describe('U13 export routes kept apart', () => {
  let f: U8Api;
  let globex: string;
  let connection: string;
  let exportImportId: string;
  let syncRun: string;
  let before: unknown;
  const acme = () => f.s.acme.organisationId;

  const snapshot = async () => ({
    rows: (
      await f.su(
        `SELECT (SELECT json_agg(e ORDER BY id)::text FROM export_imports e WHERE organisation_id = $1) AS imports,
                (SELECT json_agg(c ORDER BY connection_id)::text FROM connections c WHERE organisation_id = $1) AS connections,
                (SELECT json_agg(s ORDER BY sync_run_id)::text FROM sync_runs s WHERE organisation_id = $1) AS runs,
                (SELECT count(*) FROM pgboss.job WHERE data::text LIKE '%' || $1 || '%') AS jobs`,
        [acme()],
      )
    ).rows[0],
    objects: (await f.store.forOrganisation(acme()).list()).map((o) => o.key).sort(),
  });

  beforeAll(async () => {
    f = await u8Api();
    globex = await f.ownerCookie('globex');
    testFixture.setExportImport({ label: 'G', mediaTypes: ['application/zip'], maxBytes: 65_536 });
    connection = await f.connection('acme', { account: null });
    exportImportId = randomUUID();
    const key = `${acme()}/exports/${exportImportId}.zip`;
    await f.store.forOrganisation(acme()).put(key, Buffer.from('PK generated'));
    await f.su(
      `INSERT INTO export_imports (id, organisation_id, connection_id, uploaded_by, size_bytes, status, object_key, projects_found)
       VALUES ($1, $2, $3, $4, 12, 'choosing', $5, '[{"scopeId":"project:g-p-1","label":"P","conversations":1}]')`,
      [exportImportId, acme(), connection, f.s.acme.ownerId, key],
    );
    syncRun = (
      await f.su(
        `INSERT INTO sync_runs (organisation_id, connection_id, trigger) VALUES ($1, $2, 'export') RETURNING sync_run_id`,
        [acme(), connection],
      )
    ).rows[0]!.sync_run_id as string;
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    before = await snapshot();
  });

  const refusedOrSkipped = (a: { statusCode: number; json(): unknown }) => {
    if (a.statusCode === 200)
      expect(JSON.stringify(a.json())).toMatch(/"action":"skip"|"moved":false|"imports":\[\]/);
    else expect([404, 409]).toContain(a.statusCode);
  };
  const internal = (method: 'GET' | 'POST', url: string, body?: object) =>
    f.call({
      method,
      url,
      host: 'api',
      token: SYSTEM_TOKENS.worker,
      headers: { 'x-organisation-id': f.s.globex.organisationId },
      ...(body ? { body } : {}),
    });

  it('isolation: POST /v1/connections/{connectionId}/exports', async () => {
    const body = multipart('export.zip', Buffer.from('PK\x03\x04generated'));
    refusedOrSkipped(
      await f.call({
        method: 'POST',
        url: `/v1/connections/${connection}/exports`,
        org: 'globex',
        cookie: globex,
        payload: body.payload,
        headers: { 'content-type': body.contentType, 'idempotency-key': randomUUID() },
      }),
    );
    expect(await snapshot()).toEqual(before);
  });

  for (const [name, method, path, body] of [
    ['isolation: GET /v1/connections/{connectionId}/exports', 'GET', '/v1/connections/:c/exports'],
    ['isolation: GET /v1/exports/{exportImportId}', 'GET', '/v1/exports/:e'],
    [
      'isolation: PUT /v1/exports/{exportImportId}/projects',
      'PUT',
      '/v1/exports/:e/projects',
      { scopeIds: ['project:g-p-1'] },
    ],
  ] as const satisfies readonly (readonly [string, string, string, object?])[])
    it(name, async () => {
      const url = path.replace(':c', connection).replace(':e', exportImportId);
      refusedOrSkipped(
        await f.call({
          method: method as 'GET' | 'PUT',
          url,
          org: 'globex',
          cookie: globex,
          ...(body ? { body } : {}),
        }),
      );
      expect(await snapshot()).toEqual(before);
    });

  for (const [name, method, path, body] of [
    [
      'isolation: POST /internal/ingestion/sync-runs/{syncRunId}/renew',
      'POST',
      '/internal/ingestion/sync-runs/:r/renew',
    ],
    [
      'isolation: GET /internal/ingestion/exports/{exportImportId}',
      'GET',
      '/internal/ingestion/exports/:e',
    ],
    [
      'isolation: POST /internal/ingestion/exports/{exportImportId}/scan-result',
      'POST',
      '/internal/ingestion/exports/:e/scan-result',
      { outcome: 'refused', reason: 'not a zip' },
    ],
    [
      'isolation: POST /internal/ingestion/exports/{exportImportId}/fail',
      'POST',
      '/internal/ingestion/exports/:e/fail',
      { reason: 'the import was interrupted' },
    ],
    // Worker job types: each handler's first call is the export lookup, for the job's organisation.
    ['isolation: job export.scan', 'GET', '/internal/ingestion/exports/:e'],
    [
      'isolation: job export.import',
      'POST',
      '/internal/ingestion/connections/:c/sync-runs',
      { trigger: 'export', exportImportId: ':e' },
    ],
  ] as const satisfies readonly (readonly [string, string, string, object?])[])
    it(name, async () => {
      const url = path
        .replace(':c', connection)
        .replace(':e', exportImportId)
        .replace(':r', syncRun);
      const payload = body
        ? JSON.parse(JSON.stringify(body).replace(':e', exportImportId))
        : undefined;
      refusedOrSkipped(await internal(method, url, payload));
      expect(await snapshot()).toEqual(before);
    });
});

/**
 * NFR14.7 (U13 security design, Isolation): a session for organisation B (Globex) neither reads
 * nor changes organisation A's (Acme) export imports. The test name is literal:
 * scripts/check-isolation.ts reads it from this file's text (NFR14.3).
 */
describe('U13 export imports kept apart (table)', () => {
  let t: TestDb;
  let s: Seeded;

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    const su = (text: string, params: unknown[] = []) => t.pool('superuser').query(text, params);
    await su(
      `INSERT INTO connector_kinds (kind_id, display_name, contract_version, status, scope_kinds, credential_fields, push_mode)
       VALUES ('test-kind', 'Test kind', 1, 'available', '{project}', '[]', 'none') ON CONFLICT DO NOTHING`,
    );
    const c = (
      await su(
        `INSERT INTO connections (organisation_id, kind_id, display_name) VALUES ($1, 'test-kind', 'Test')
         RETURNING connection_id`,
        [s.acme.organisationId],
      )
    ).rows[0].connection_id as string;
    await su(
      `INSERT INTO export_imports (id, organisation_id, connection_id, uploaded_by, size_bytes)
       VALUES ($1, $2, $3, 'person-generated', 10)`,
      [randomUUID(), s.acme.organisationId, c],
    );
  });
  afterAll(() => t.close());

  it('isolation: table export_imports', async () => {
    const table = 'export_imports';
    const acme = s.acme.organisationId;
    const client = await t.pool('ce_api').connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [
        s.globex.organisationId,
      ]);
      const ofA = `WHERE organisation_id = '${acme}'`;
      expect((await client.query(`SELECT 1 FROM ${table} ${ofA}`)).rows).toEqual([]);
      expect(
        (await client.query(`UPDATE ${table} SET organisation_id = organisation_id ${ofA}`))
          .rowCount,
      ).toBe(0);
      expect((await client.query(`DELETE FROM ${table} ${ofA}`)).rowCount).toBe(0);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    const { rows } = await t
      .pool('superuser')
      .query(`SELECT count(*)::int AS n FROM ${table} WHERE organisation_id = $1`, [acme]);
    expect(rows[0]!.n).toBe(1);
  });
});

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ObjectKeyError } from '../../src/ingestion/object-store.ts';
import type { Job } from '../../src/jobs/job-queue.ts';
import { multipart, u8Api, SYSTEM_TOKENS, type U8Api } from '../ingestion/harness.ts';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * NFR14.1, BR7.1 (security design, Isolation test): organisation B (Globex), through every U8
 * route, internal route, job type and the object-store prefix, never reads, syncs, uploads to,
 * downloads from, removes or is notified about organisation A's (Acme) connections and documents.
 * Test names are literal: scripts/check-isolation.ts reads them from this file's text (NFR14.3).
 */
describe('U8 organisations kept apart', () => {
  let f: U8Api;
  let globex: string;
  let connection: string;
  let doc: string;
  let upload: string;
  let textRef: string;
  let syncRun: string;
  let pushToken: string;
  let before: unknown;
  const hash = 'b'.repeat(64);

  beforeAll(async () => {
    f = await u8Api();
    await f.resetIngestion();
    globex = await f.ownerCookie('globex');
    await f.kind();
    connection = await f.connection('acme', { state: 'removed' });
    doc = await f.document('acme', connection);
    textRef = `${acme()}/docs/${doc}/1/text`;
    await f.store.forOrganisation(acme()).put(textRef, 'Acme generated text.');
    await f.docVersion('acme', doc, { n: 1, hash, textRef });
    upload = await f.document('acme', await f.uploadConnection('acme'), {
      status: 'processing',
      uploadedBy: f.s.acme.ownerId,
      uploadObjectRef: `${acme()}/uploads/${randomUUID()}`,
    });
    syncRun = (
      await f.su(
        `INSERT INTO sync_runs (organisation_id, connection_id, trigger) VALUES ($1, $2, 'scheduled')
         RETURNING sync_run_id`,
        [acme(), connection],
      )
    ).rows[0]!.sync_run_id as string;
    pushToken = randomBytes(32).toString('base64url');
    await f.su(
      `INSERT INTO push_subscriptions (connection_id, organisation_id, token_hash, provider_subscription_id)
       VALUES ($1, $2, $3, 'sub-acme')`,
      [connection, acme(), sha256(pushToken)],
    );
  });
  beforeEach(async () => {
    before = await snapshot();
  });
  afterAll(() => f.close());

  const acme = () => f.s.acme.organisationId;
  const globexId = () => f.s.globex.organisationId;
  const snapshot = async () => ({
    rows: (
      await f.su(
        `SELECT (SELECT json_agg(c ORDER BY connection_id)::text FROM connections c WHERE organisation_id = $1) AS connections,
                (SELECT json_agg(d ORDER BY source_document_id)::text FROM source_documents d WHERE organisation_id = $1) AS docs,
                (SELECT json_agg(v ORDER BY source_document_id)::text FROM source_document_versions v WHERE organisation_id = $1) AS versions,
                (SELECT json_agg(s ORDER BY sync_run_id)::text FROM sync_runs s WHERE organisation_id = $1) AS runs,
                (SELECT json_agg(p ORDER BY connection_id)::text FROM push_subscriptions p WHERE organisation_id = $1) AS push,
                (SELECT count(*) FROM notifications WHERE organisation_id = $1) AS notices,
                (SELECT count(*) FROM pgboss.job WHERE data::text LIKE '%' || $1 || '%') AS jobs`,
        [acme()],
      )
    ).rows[0],
    objects: (await f.store.forOrganisation(acme()).list()).map((o) => o.key).sort(),
  });
  const asGlobex = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: object) =>
    f.call({ method, url, org: 'globex', cookie: globex, ...(body ? { body } : {}) });
  const internal = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: object) =>
    f.call({
      method,
      url,
      host: 'api',
      token: SYSTEM_TOKENS.worker,
      headers: { 'x-organisation-id': globexId() },
      ...(body ? { body } : {}),
    });
  /**
   * An internal answer for B on A's ids: 404, 409, or a 200 that skips, queues nothing, or (the
   * idempotent listener release) is empty; each caller's snapshot proves nothing of A's changed.
   */
  const refusedOrSkipped = (a: { statusCode: number; json(): unknown }) => {
    if (a.statusCode === 200)
      expect(JSON.stringify(a.json())).toMatch(/"action":"skip"|"queued":false|^\{\}$/);
    else expect([404, 409]).toContain(a.statusCode);
  };
  const job = (type: string, payload: Record<string, unknown>): Job => ({
    jobId: `${type}/${randomUUID()}`,
    organisationId: globexId(),
    type,
    version: 1,
    payload,
    attempts: 1,
    maxAttempts: 3,
    createdAt: new Date(),
    runAfter: new Date(),
  });

  // Public routes on A's ids answer 404 to B and change nothing.
  for (const [name, method, path, body] of [
    [
      'isolation: PATCH /v1/connections/{connectionId}',
      'PATCH',
      '/v1/connections/:c',
      { displayName: 'Taken' },
    ],
    ['isolation: DELETE /v1/connections/{connectionId}', 'DELETE', '/v1/connections/:c'],
    [
      'isolation: GET /v1/connections/{connectionId}/scope-options',
      'GET',
      '/v1/connections/:c/scope-options',
    ],
    ['isolation: POST /v1/connections/{connectionId}/sync', 'POST', '/v1/connections/:c/sync'],
    ['isolation: GET /v1/uploads/{sourceDocumentId}', 'GET', '/v1/uploads/:u'],
    ['isolation: GET /v1/source-documents/{sourceDocumentId}', 'GET', '/v1/source-documents/:d'],
    [
      'isolation: GET /v1/source-documents/{sourceDocumentId}/raw',
      'GET',
      '/v1/source-documents/:d/raw',
    ],
  ] as const satisfies readonly (readonly [string, string, string, object?])[])
    it(name, async () => {
      const url = path.replace(':c', connection).replace(':u', upload).replace(':d', doc);
      const res = await asGlobex(method, url, body as object | undefined);
      expect(res.statusCode).toBe(404);
      expect(await snapshot()).toEqual(before);
    });

  it('isolation: GET /v1/connections', async () => {
    const res = await asGlobex('GET', '/v1/connections');
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.json())).not.toContain(connection);
  });

  it('isolation: GET /v1/connector-kinds', async () => {
    // Install-wide kinds only: nothing of A's connections shows.
    const res = await asGlobex('GET', '/v1/connector-kinds');
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.json())).not.toContain(connection);
  });

  it('isolation: POST /v1/connections', async () => {
    // B connecting an account of its own creates B's row only.
    const res = await asGlobex('POST', '/v1/connections', {
      kindId: 'test-fixture',
      displayName: 'Globex test',
      credentials: { token: `globex-${randomUUID()}` },
    });
    expect(res.statusCode).toBe(201);
    expect(JSON.stringify(res.json())).not.toContain(connection);
    expect(await snapshot()).toEqual(before);
  });

  it('isolation: POST /v1/uploads', async () => {
    const body = multipart('globex.txt', 'Globex generated text.');
    const res = await f.call({
      method: 'POST',
      url: '/v1/uploads',
      org: 'globex',
      cookie: globex,
      payload: body.payload,
      headers: { 'content-type': body.contentType, 'idempotency-key': randomUUID() },
    });
    expect(res.statusCode).toBe(202);
    const keys = (await f.store.forOrganisation(globexId()).list()).map((o) => o.key);
    expect(keys.every((k) => k.startsWith(`${globexId()}/`))).toBe(true);
    expect(await snapshot()).toEqual(before);
  });

  it('isolation: POST /v1/connector-push/{pushToken}', async () => {
    // A's token names A's (removed) connection only: the same 202 as any token, nothing queued.
    const res = await f.call({
      method: 'POST',
      url: `/v1/connector-push/${pushToken}`,
      host: 'localhost',
      payload: '{"change":"x"}',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
    });
    expect(res.statusCode).toBe(202);
    expect(await snapshot()).toEqual(before);
  });

  // Internal routes, called with B's organisation on A's ids.
  for (const [name, method, path, body] of [
    [
      'isolation: POST /internal/ingestion/connections/{connectionId}/sync-runs',
      'POST',
      '/internal/ingestion/connections/:c/sync-runs',
      { trigger: 'scheduled' },
    ],
    [
      'isolation: POST /internal/ingestion/sync-runs/{syncRunId}/page-check',
      'POST',
      '/internal/ingestion/sync-runs/:r/page-check',
      { entries: [{ externalId: 'e-1', deleted: true }] },
    ],
    [
      'isolation: POST /internal/ingestion/sync-runs/{syncRunId}/page-commit',
      'POST',
      '/internal/ingestion/sync-runs/:r/page-commit',
      { entries: [{ externalId: 'e-1', action: 'delete' }], nextCursor: null },
    ],
    [
      'isolation: POST /internal/ingestion/sync-runs/{syncRunId}/finish',
      'POST',
      '/internal/ingestion/sync-runs/:r/finish',
      {
        documentsSeen: 0,
        documentsFetched: 0,
        documentsChanged: 0,
        documentsSkipped: 0,
        failure: null,
        continue: false,
      },
    ],
    [
      'isolation: POST /internal/ingestion/connections/{connectionId}/push-setup',
      'POST',
      '/internal/ingestion/connections/:c/push-setup',
      { remove: true },
    ],
    [
      'isolation: PUT /internal/ingestion/connections/{connectionId}/push',
      'PUT',
      '/internal/ingestion/connections/:c/push',
      { status: 'removed' },
    ],
    [
      'isolation: POST /internal/ingestion/connections/{connectionId}/listener',
      'POST',
      '/internal/ingestion/connections/:c/listener',
    ],
    [
      'isolation: DELETE /internal/ingestion/connections/{connectionId}/listener',
      'DELETE',
      '/internal/ingestion/connections/:c/listener',
    ],
    [
      'isolation: POST /internal/ingestion/connections/{connectionId}/sync-requests',
      'POST',
      '/internal/ingestion/connections/:c/sync-requests',
      { trigger: 'push' },
    ],
    [
      'isolation: GET /internal/ingestion/uploads/{sourceDocumentId}',
      'GET',
      '/internal/ingestion/uploads/:u',
    ],
    [
      'isolation: POST /internal/ingestion/uploads/{sourceDocumentId}/result',
      'POST',
      '/internal/ingestion/uploads/:u/result',
      { outcome: 'unreadable', reason: 'damaged' },
    ],
    [
      'isolation: GET /internal/ingestion/source-documents/{sourceDocumentId}/versions/{contentHash}',
      'GET',
      '/internal/ingestion/source-documents/:d/versions/:h',
    ],
    [
      'isolation: POST /internal/ingestion/source-documents/{sourceDocumentId}/versions/{contentHash}/release',
      'POST',
      '/internal/ingestion/source-documents/:d/versions/:h/release',
    ],
  ] as const satisfies readonly (readonly [string, string, string, object?])[])
    it(name, async () => {
      const url = path
        .replace(':c', connection)
        .replace(':r', syncRun)
        .replace(':u', upload)
        .replace(':d', doc)
        .replace(':h', hash);
      refusedOrSkipped(await internal(method, url, body as object | undefined));
      expect(await snapshot()).toEqual(before);
    });

  // Worker job types: each handler's first call is the internal route named, with the job's own
  // organisation (B), so A's ids are refused before anything is read or written.
  for (const [name, method, path, body] of [
    [
      'isolation: job connection.sync',
      'POST',
      '/internal/ingestion/connections/:c/sync-runs',
      { trigger: 'scheduled' },
    ],
    [
      'isolation: job connection.push-setup',
      'POST',
      '/internal/ingestion/connections/:c/push-setup',
      { remove: false },
    ],
    ['isolation: job connection.listen', 'POST', '/internal/ingestion/connections/:c/listener'],
    ['isolation: job upload.process', 'GET', '/internal/ingestion/uploads/:u'],
  ] as const satisfies readonly (readonly [string, string, string, object?])[])
    it(name, async () => {
      const url = path.replace(':c', connection).replace(':u', upload);
      refusedOrSkipped(await internal(method, url, body as object | undefined));
      expect(await snapshot()).toEqual(before);
    });

  // Api-side content jobs, run for B on A's ids.
  for (const [name, type, payload] of [
    ['isolation: job source.remove-content', 'source.remove-content', 'connection'],
    ['isolation: job source.purge-raw', 'source.purge-raw', null],
    ['isolation: job source.retention', 'source.retention', null],
    ['isolation: job source.orphan-cleanup', 'source.orphan-cleanup', null],
  ] as const)
    it(name, async () => {
      const jobs = f.ingestion.contentJobs;
      await jobs[type](job(type, payload ? { connectionId: connection } : {}));
      expect(await snapshot()).toEqual(before);
    });

  it('isolation: job content.changed', async () => {
    // Published only by page-commit for the run's own organisation: B committing on A's run
    // publishes nothing that names A's documents (the snapshot counts every job naming A).
    refusedOrSkipped(
      await internal('POST', `/internal/ingestion/sync-runs/${syncRun}/page-commit`, {
        entries: [{ externalId: 'e-1', action: 'delete' }],
        nextCursor: null,
      }),
    );
    const { rows } = await f.su(
      `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'content.changed' AND data::text LIKE '%' || $1 || '%'`,
      [doc],
    );
    expect(rows).toEqual([{ n: 0 }]);
    expect(await snapshot()).toEqual(before);
  });

  for (const [name, table] of [
    ['isolation: table connections', 'connections'],
    ['isolation: table push_subscriptions', 'push_subscriptions'],
    ['isolation: table source_documents', 'source_documents'],
    ['isolation: table source_document_versions', 'source_document_versions'],
    ['isolation: table sync_runs', 'sync_runs'],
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
      // A's rows are really there, so the empty read above is the policy at work.
      const { rows } = await f.su(
        `SELECT count(*)::int AS n FROM ${table} WHERE organisation_id = $1`,
        [acme()],
      );
      expect(rows[0]!.n).toBeGreaterThan(0);
    });

  it('B’s object-store view refuses A’s prefix before any call', async () => {
    const b = f.store.forOrganisation(globexId());
    await expect(b.get(textRef)).rejects.toBeInstanceOf(ObjectKeyError);
    await expect(b.list(`${acme()}/`)).rejects.toBeInstanceOf(ObjectKeyError);
    await expect(b.delete(textRef)).rejects.toBeInstanceOf(ObjectKeyError);
    await expect(b.presignGet(textRef, { expiresInSeconds: 60 })).rejects.toBeInstanceOf(
      ObjectKeyError,
    );
    expect(await snapshot()).toEqual(before);
  });
});

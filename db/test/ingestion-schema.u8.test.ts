import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { seedOrganisations, type Seeded } from '../../test/fixtures.ts';

/**
 * U8 entities.md and the NFR designs (security NFR14.1, scalability run guard, reliability
 * breaker): migration 0018's tables, keys, checks, row-level security, grants and the two
 * system-role functions; and U7's notification checks widened with U8's kinds.
 */
describe('U8 ingestion tables', () => {
  let t: TestDb;
  let s: Seeded;
  const ORG_TABLES = [
    'connections',
    'push_subscriptions',
    'source_documents',
    'source_document_versions',
    'sync_runs',
  ];

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    await su(
      `INSERT INTO connector_kinds (kind_id, display_name, contract_version, status, scope_kinds, credential_fields, push_mode)
       VALUES ('test-kind', 'Test kind', 1, 'available', '{folder}', '[]', 'webhook')
       ON CONFLICT DO NOTHING`,
    );
  });
  afterAll(() => t.close());

  const su = (text: string, params: unknown[] = []) => t.pool('superuser').query(text, params);

  async function asRole(
    role: 'ce_api' | 'ce_worker' | 'ce_system',
    organisationId: string | null,
    text: string,
    params: unknown[] = [],
  ) {
    const client = await t.pool(role).connect();
    try {
      await client.query('BEGIN');
      if (organisationId)
        await client.query("SELECT set_config('app.organisation_id', $1, true)", [organisationId]);
      return await client.query(text, params);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  const connection = (
    org: string,
    o: {
      kind?: string;
      account?: string | null;
      state?: string;
      health?: string;
      failure?: string | null;
    } = {},
  ) =>
    su(
      `INSERT INTO connections (organisation_id, kind_id, display_name, external_account_id, state, health, failure_kind)
       VALUES ($1, $2, 'Test', $3, $4, $5, $6) RETURNING connection_id`,
      [
        org,
        o.kind ?? 'test-kind',
        o.account === undefined ? `acct-${randomUUID()}` : o.account,
        o.state ?? 'active',
        o.health ?? 'waiting-first-sync',
        o.failure ?? null,
      ],
    ).then((r) => r.rows[0].connection_id as string);

  const document = (org: string, connectionId: string, externalId = `ext-${randomUUID()}`) =>
    su(
      `INSERT INTO source_documents (organisation_id, connection_id, external_id, kind, title, source_timestamp, status)
       VALUES ($1, $2, $3, 'document', 'Generated title', now(), 'active') RETURNING source_document_id`,
      [org, connectionId, externalId],
    ).then((r) => r.rows[0].source_document_id as string);

  const version = (org: string, docId: string, n: number, hash: string) =>
    su(
      `INSERT INTO source_document_versions (source_document_id, organisation_id, version_number, content_hash, text_ref, excerpt_index, text_length, changed_at)
       VALUES ($1, $2, $3, $4, 'k', '[]', 10, now())`,
      [docId, org, n, hash],
    );

  it('creates the five organisation tables with row-level security, and the two install-wide tables without', async () => {
    const { rows } = await su(
      `SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = ANY($1) ORDER BY tablename`,
      [[...ORG_TABLES, 'connector_kinds', 'connector_kind_breakers']],
    );
    expect(Object.fromEntries(rows.map((r) => [r.tablename, r.rowsecurity]))).toEqual({
      connections: true,
      push_subscriptions: true,
      source_documents: true,
      source_document_versions: true,
      sync_runs: true,
      connector_kinds: false,
      connector_kind_breakers: false,
    });
  });

  it("hides A's rows from organisation B as ce_api, and B cannot write them; ce_worker has no grant", async () => {
    const acme = s.acme.organisationId;
    const c = await connection(acme);
    const d = await document(acme, c);
    await version(acme, d, 1, 'h1');
    await su(
      `INSERT INTO push_subscriptions (connection_id, organisation_id, token_hash) VALUES ($1, $2, $3)`,
      [c, acme, `hash-${randomUUID()}`],
    );
    await su(
      `INSERT INTO sync_runs (organisation_id, connection_id, trigger) VALUES ($1, $2, 'scheduled')`,
      [acme, c],
    );
    for (const table of ORG_TABLES) {
      expect((await asRole('ce_api', acme, `SELECT 1 FROM ${table}`)).rowCount).toBeGreaterThan(0);
      // Globex has rows of its own (its upload connection); none of acme's is visible to it.
      expect(
        (
          await asRole(
            'ce_api',
            s.globex.organisationId,
            `SELECT 1 FROM ${table} WHERE organisation_id = $1`,
            [acme],
          )
        ).rows,
      ).toEqual([]);
      await expect(asRole('ce_worker', acme, `SELECT 1 FROM ${table}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
    expect(
      (
        await asRole(
          'ce_api',
          s.globex.organisationId,
          `UPDATE connections SET display_name = 'x' WHERE connection_id = $1`,
          [c],
        )
      ).rowCount,
    ).toBe(0);
    await expect(
      asRole(
        'ce_api',
        s.globex.organisationId,
        `INSERT INTO source_documents (organisation_id, connection_id, external_id, kind, title, source_timestamp) VALUES ($1, $2, 'x', 'document', 't', now())`,
        [acme, c],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('refuses an unknown state, health or failure kind', async () => {
    const org = s.acme.organisationId;
    await expect(connection(org, { state: 'paused' })).rejects.toMatchObject({ code: '23514' });
    await expect(connection(org, { health: 'broken' })).rejects.toMatchObject({ code: '23514' });
    await expect(connection(org, { failure: 'network' })).rejects.toMatchObject({ code: '23514' });
  });

  it('refuses a second live connection of the same kind and account, even across organisations, but not after removal', async () => {
    const account = `tenant-${randomUUID()}`;
    await connection(s.acme.organisationId, { account });
    await expect(connection(s.globex.organisationId, { account })).rejects.toMatchObject({
      code: '23505',
    });
    await su(`UPDATE connections SET state = 'removed' WHERE external_account_id = $1`, [account]);
    await expect(connection(s.globex.organisationId, { account })).resolves.toBeTypeOf('string');
    // No account at all (the built-in upload connection) is never a clash.
    await connection(s.acme.organisationId, { account: null });
    await connection(s.acme.organisationId, { account: null });
  });

  it('ingestion_account_taken answers across organisations, false for a removed one, and only for ce_api', async () => {
    const account = `tenant-${randomUUID()}`;
    const taken = (org: string) =>
      asRole('ce_api', org, `SELECT ingestion_account_taken('test-kind', $1) AS taken`, [
        account,
      ]).then((r) => r.rows[0].taken as boolean);
    expect(await taken(s.globex.organisationId)).toBe(false);
    const c = await connection(s.acme.organisationId, { account });
    expect(await taken(s.globex.organisationId)).toBe(true);
    await su(`UPDATE connections SET state = 'removed' WHERE connection_id = $1`, [c]);
    expect(await taken(s.globex.organisationId)).toBe(false);
    await expect(
      asRole('ce_worker', null, `SELECT ingestion_account_taken('test-kind', 'x')`),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('refuses a second external id per connection, and a second version number or hash per document', async () => {
    const org = s.acme.organisationId;
    const c = await connection(org);
    const d = await document(org, c, 'same-external');
    await expect(document(org, c, 'same-external')).rejects.toMatchObject({ code: '23505' });
    await version(org, d, 1, 'hash-a');
    await expect(version(org, d, 1, 'hash-b')).rejects.toMatchObject({ code: '23505' });
    await expect(version(org, d, 2, 'hash-a')).rejects.toMatchObject({ code: '23505' });
    await expect(version(org, d, 2, 'hash-b')).resolves.toMatchObject({ rowCount: 1 });
  });

  it('refuses an unknown document kind, status, unreadable reason, sync trigger or outcome, and text over 5,000,000 characters', async () => {
    const org = s.acme.organisationId;
    const c = await connection(org);
    const d = await document(org, c);
    const bad = [
      `UPDATE source_documents SET kind = 'email' WHERE source_document_id = '${d}'`,
      `UPDATE source_documents SET status = 'gone' WHERE source_document_id = '${d}'`,
      `UPDATE source_documents SET unreadable_reason = 'corrupt' WHERE source_document_id = '${d}'`,
      `INSERT INTO sync_runs (organisation_id, connection_id, trigger) VALUES ('${org}', '${c}', 'manual')`,
      `INSERT INTO sync_runs (organisation_id, connection_id, trigger, outcome) VALUES ('${org}', '${c}', 'push', 'meh')`,
      `INSERT INTO source_document_versions (source_document_id, organisation_id, version_number, content_hash, excerpt_index, text_length, changed_at) VALUES ('${d}', '${org}', 9, 'big', '[]', 5000001, now())`,
      `INSERT INTO source_document_versions (source_document_id, organisation_id, version_number, content_hash, excerpt_index, text_length, changed_at) VALUES ('${d}', '${org}', 9, 'none', '[]', 0, now())`,
    ];
    for (const statement of bad)
      await expect(su(statement)).rejects.toMatchObject({ code: '23514' });
  });

  it('push_subscriptions.token_hash is unique; ingestion_push_target answers organisation, connection, kind and (U11) pending only', async () => {
    const org = s.globex.organisationId;
    const c = await connection(org);
    const hash = createHash('sha256').update(randomUUID()).digest('hex');
    await su(
      `INSERT INTO push_subscriptions (connection_id, organisation_id, token_hash) VALUES ($1, $2, $3)`,
      [c, org, hash],
    );
    const c2 = await connection(org);
    await expect(
      su(
        `INSERT INTO push_subscriptions (connection_id, organisation_id, token_hash) VALUES ($1, $2, $3)`,
        [c2, org, hash],
      ),
    ).rejects.toMatchObject({ code: '23505' });
    // No organisation is set: the lookup works from the hash alone.
    const found = await asRole('ce_api', null, `SELECT * FROM ingestion_push_target($1)`, [hash]);
    expect(found.rows).toEqual([
      { organisation_id: org, connection_id: c, kind_id: 'test-kind', pending: false },
    ]);
    expect(
      (await asRole('ce_api', null, `SELECT * FROM ingestion_push_target('unknown')`)).rows,
    ).toEqual([]);
    await expect(
      asRole('ce_worker', null, `SELECT * FROM ingestion_push_target($1)`, [hash]),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('lets ce_api read and write connector_kinds and connector_kind_breakers without an organisation', async () => {
    await expect(
      asRole(
        'ce_api',
        null,
        `INSERT INTO connector_kinds (kind_id, display_name, contract_version, status, scope_kinds, credential_fields, push_mode)
         VALUES ('another-kind', 'Another', 1, 'refused', '{}', '[]', 'none')`,
      ),
    ).resolves.toMatchObject({ rowCount: 1 });
    await expect(
      asRole(
        'ce_api',
        null,
        `UPDATE connector_kinds SET refused_reason = 'r' WHERE kind_id = 'test-kind'`,
      ),
    ).resolves.toMatchObject({ rowCount: 1 });
    await expect(
      asRole(
        'ce_api',
        null,
        `INSERT INTO connector_kind_breakers (kind_id, open_until) VALUES ('test-kind', now())`,
      ),
    ).resolves.toMatchObject({ rowCount: 1 });
    await expect(asRole('ce_api', null, `SELECT * FROM connector_kinds`)).resolves.toMatchObject({
      rowCount: expect.any(Number),
    });
    await expect(asRole('ce_worker', null, `SELECT * FROM connector_kinds`)).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('has the built-in upload kind and one upload connection per organisation', async () => {
    const { rows } = await su(
      `SELECT built_in, status, push_mode FROM connector_kinds WHERE kind_id = 'upload'`,
    );
    expect(rows).toEqual([{ built_in: true, status: 'available', push_mode: 'none' }]);
    const per = await su(
      `SELECT organisation_id, count(*)::int AS n FROM connections WHERE kind_id = 'upload' GROUP BY organisation_id`,
    );
    expect(per.rows).toHaveLength(2);
    expect(per.rows.every((r) => r.n === 1)).toBe(true);
  });

  it('re-seals connection credentials and push secrets with the current key, keeping their binding (NFR5.3)', async () => {
    const { parseKeyring, sealKey, openKey, sealedToJson, sealedFromJson } =
      await import('../src/ai-key-seal.ts');
    const { resealAiKeys } = await import('../src/reseal-ai-keys.ts');
    const k = (n: number) => `${n}:${Buffer.alloc(32, n).toString('base64')}`;
    const old = parseKeyring(k(1));
    const org = s.globex.organisationId;
    const c = await connection(org);
    const credentialsAt = { organisationId: org, credentialId: `connection:${c}` };
    const secretAt = { organisationId: org, credentialId: `push:${c}` };
    await su(`UPDATE connections SET sealed_credentials = $2 WHERE connection_id = $1`, [
      c,
      JSON.stringify(sealedToJson(sealKey(old, '{"token":"generated"}', credentialsAt))),
    ]);
    await su(
      `INSERT INTO push_subscriptions (connection_id, organisation_id, token_hash, sealed_secret) VALUES ($1, $2, $3, $4)`,
      [
        c,
        org,
        `reseal-${c}`,
        JSON.stringify(sealedToJson(sealKey(old, 'generated-secret', secretAt))),
      ],
    );
    await resealAiKeys({
      url: t.url('ce_migrate'),
      keys: `${k(1)},${k(2)}`,
      print: () => undefined,
    });
    const ring = parseKeyring(`${k(1)},${k(2)}`);
    const row = (
      await su(`SELECT sealed_credentials FROM connections WHERE connection_id = $1`, [c])
    ).rows[0];
    const sub = (
      await su(`SELECT sealed_secret FROM push_subscriptions WHERE connection_id = $1`, [c])
    ).rows[0];
    expect(row.sealed_credentials.keyVersion).toBe(2);
    expect(sub.sealed_secret.keyVersion).toBe(2);
    expect(openKey(ring, sealedFromJson(row.sealed_credentials), credentialsAt)).toEqual({
      ok: true,
      key: '{"token":"generated"}',
    });
    expect(openKey(ring, sealedFromJson(sub.sealed_secret), secretAt)).toEqual({
      ok: true,
      key: 'generated-secret',
    });
  });

  it('re-seals chat app keys with the current key, bound to the organisation and link (U16, SD4)', async () => {
    const { parseKeyring, sealKey, openKey, sealedToJson, sealedFromJson } =
      await import('../src/ai-key-seal.ts');
    const { resealAiKeys } = await import('../src/reseal-ai-keys.ts');
    const k = (n: number) => `${n}:${Buffer.alloc(32, n).toString('base64')}`;
    const org = s.globex.organisationId;
    const linkId = randomUUID();
    const at = { organisationId: org, credentialId: linkId };
    await su(
      `INSERT INTO chat_workspace_links (chat_workspace_link_id, organisation_id, platform, external_workspace_id, linked_by, sealed_credentials) VALUES ($1, $2, 'slack', $3, $4, $5)`,
      [
        linkId,
        org,
        `T-${linkId}`,
        s.globex.ownerId,
        JSON.stringify(
          sealedToJson(sealKey(parseKeyring(k(1)), '{"botToken":"b","signingSecret":"s"}', at)),
        ),
      ],
    );
    await resealAiKeys({
      url: t.url('ce_migrate'),
      keys: `${k(1)},${k(2)}`,
      print: () => undefined,
    });
    const row = (
      await su(
        `SELECT sealed_credentials FROM chat_workspace_links WHERE chat_workspace_link_id = $1`,
        [linkId],
      )
    ).rows[0];
    expect(row.sealed_credentials.keyVersion).toBe(2);
    expect(
      openKey(parseKeyring(`${k(1)},${k(2)}`), sealedFromJson(row.sealed_credentials), at),
    ).toEqual({ ok: true, key: '{"botToken":"b","signingSecret":"s"}' });
  });

  it('accepts the U8 notification kinds and subject types, and still refuses unknown ones', async () => {
    const org = s.acme.organisationId;
    const add = (kind: string, subjectType: string) =>
      su(
        `INSERT INTO notifications (organisation_id, recipient_id, kind, subject_type, subject_id) VALUES ($1, $2, $3, $4, $5)`,
        [org, s.acme.ownerId, kind, subjectType, randomUUID()],
      );
    await expect(add('connection-failed', 'connection')).resolves.toMatchObject({ rowCount: 1 });
    await expect(add('connection-recovered', 'connection')).resolves.toMatchObject({ rowCount: 1 });
    await expect(add('upload-unreadable', 'source-document')).resolves.toMatchObject({
      rowCount: 1,
    });
    await expect(add('connection-lost', 'connection')).rejects.toMatchObject({ code: '23514' });
    await expect(add('connection-failed', 'sync-run')).rejects.toMatchObject({ code: '23514' });
    await expect(
      su(
        `INSERT INTO notification_preferences (organisation_id, user_id, kind, email) VALUES ($1, $2, 'upload-unreadable', false)`,
        [org, s.acme.ownerId],
      ),
    ).resolves.toMatchObject({ rowCount: 1 });
  });
});

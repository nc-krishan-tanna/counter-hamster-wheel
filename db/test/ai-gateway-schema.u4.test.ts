import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { seedOrganisations, type Seeded, type SeededOrg } from '../../test/fixtures.ts';

const U4_TABLES = ['ai_model_configs', 'ai_provider_credentials'] as const;

/** NFR14.2, entities.md: U4's two tables, row-level security, ce_api-only grants, composite keys. */
describe('U4 AI gateway tables', () => {
  let t: TestDb;
  let s: Seeded;
  const acmeCredential = randomUUID();
  const globexCredential = randomUUID();

  const insertCredential = (org: SeededOrg, id: string) =>
    t.pool('ce_migrate').query(
      `INSERT INTO ai_provider_credentials (id, organisation_id, key_version, nonce, ciphertext, auth_tag, created_by)
         VALUES ($1, $2, 1, $3, $4, $5, $6)`,
      [id, org.organisationId, randomBytes(12), randomBytes(20), randomBytes(16), org.ownerId],
    );
  const insertConfig = (org: SeededOrg, credentialId: string | null) =>
    t.pool('ce_migrate').query(
      `INSERT INTO ai_model_configs (organisation_id, main_connection, main_provider, main_model, main_credential_id, updated_by)
         VALUES ($1, 'provider', 'anthropic', 'claude-test', $2, $3)`,
      [org.organisationId, credentialId, org.ownerId],
    );

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    await insertCredential(s.acme, acmeCredential);
    await insertCredential(s.globex, globexCredential);
    await insertConfig(s.acme, acmeCredential);
    await insertConfig(s.globex, globexCredential);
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

  it.each(U4_TABLES)('%s exists with row-level security on', async (table) => {
    const { rows } = await t
      .pool('superuser')
      .query('SELECT rowsecurity FROM pg_tables WHERE schemaname = $1 AND tablename = $2', [
        'public',
        table,
      ]);
    expect(rows).toEqual([{ rowsecurity: true }]);
  });

  it.each(U4_TABLES)('%s shows organisation A only its own rows as ce_api', async (table) => {
    const { rows } = await asRole(
      'ce_api',
      s.acme.organisationId,
      `SELECT organisation_id FROM ${table}`,
    );
    expect(rows).toEqual([{ organisation_id: s.acme.organisationId }]);
  });

  it("refuses organisation B writing a row for A, and changes none of A's rows", async () => {
    await expect(
      asRole(
        'ce_api',
        s.globex.organisationId,
        `INSERT INTO ai_provider_credentials (organisation_id, key_version, nonce, ciphertext, auth_tag, created_by)
         VALUES ($1, 1, '\\x00', '\\x00', '\\x00', $2)`,
        [s.acme.organisationId, s.acme.ownerId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    const updated = await asRole(
      'ce_api',
      s.globex.organisationId,
      `UPDATE ai_model_configs SET main_model = 'stolen' WHERE organisation_id = $1`,
      [s.acme.organisationId],
    );
    expect(updated.rowCount).toBe(0);
    const deleted = await asRole(
      'ce_api',
      s.globex.organisationId,
      `DELETE FROM ai_provider_credentials WHERE id = $1`,
      [acmeCredential],
    );
    expect(deleted.rowCount).toBe(0);
  });

  it.each(U4_TABLES)('%s gives ce_worker no access at all', async (table) => {
    await expect(
      asRole('ce_worker', s.acme.organisationId, `SELECT 1 FROM ${table}`),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it("refuses a config pointing at another organisation's credential (composite key)", async () => {
    await expect(
      t
        .pool('ce_migrate')
        .query(
          `UPDATE ai_model_configs SET light_connection = 'provider', light_provider = 'openai', light_model = 'gpt-test', light_credential_id = $1 WHERE organisation_id = $2`,
          [globexCredential, s.acme.organisationId],
        ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('keeps one config per organisation', async () => {
    await expect(insertConfig(s.acme, null)).rejects.toMatchObject({ code: '23505' });
  });

  it('refuses an unknown provider, status or connection', async () => {
    await expect(
      t
        .pool('ce_migrate')
        .query(`UPDATE ai_model_configs SET main_provider = 'acme-ai' WHERE organisation_id = $1`, [
          s.acme.organisationId,
        ]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      t
        .pool('ce_migrate')
        .query(`UPDATE ai_model_configs SET status = 'great' WHERE organisation_id = $1`, [
          s.acme.organisationId,
        ]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('starts a config untested and a credential not needing re-entry', async () => {
    const { rows } = await asRole(
      'ce_api',
      s.acme.organisationId,
      `SELECT c.status, k.needs_reentry FROM ai_model_configs c JOIN ai_provider_credentials k ON k.id = c.main_credential_id`,
    );
    expect(rows).toEqual([{ status: 'untested', needs_reentry: false }]);
  });
});

import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openKey, parseKeyring, sealKey, type Keyring } from '../src/ai-key-seal.ts';
import { checkMigrate, runMigrate } from '../src/migrate.ts';
import { resealAiKeys } from '../src/reseal-ai-keys.ts';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { seedOrganisations, type Seeded, type SeededOrg } from '../../test/fixtures.ts';

const keyB64 = () => randomBytes(32).toString('base64');
const PLAIN = 'test-key-not-real-reseal';

/** Every name `migrate --check` needs, so only the AI key decides the outcome. */
const deployEnv = (aiKeys?: string): Record<string, string> => ({
  DATABASE_URL_MIGRATE: 'x',
  BETTER_AUTH_SECRET: 'x',
  DATABASE_URL_API: 'x',
  DATABASE_URL_WORKER: 'x',
  DATABASE_URL_SYSTEM: 'x',
  PUBLIC_BASE_DOMAIN: 'x',
  SYSTEM_TOKEN_WORKER: 'x',
  MAIL_PROVIDER: 'mailpit',
  MAILPIT_URL: 'x',
  MAIL_FROM_ADDRESS: 'x',
  INSTALL_MODE: 'self-hosted',
  ...(aiKeys !== undefined ? { AI_KEY_ENCRYPTION_KEYS: aiKeys } : {}),
});

/** Security design (start-up check, rotation W6), NFR5.1: migrate's key checks and the reseal. */
describe('AI key checks in migrate, and the reseal command', () => {
  let t: TestDb;
  let s: Seeded;
  const v1 = keyB64();
  const ring1: Keyring = parseKeyring(`1:${v1}`);

  async function storeKey(org: SeededOrg, ring: Keyring) {
    const id = randomUUID();
    const sealed = sealKey(ring, PLAIN, { organisationId: org.organisationId, credentialId: id });
    await t.pool('ce_migrate').query(
      `INSERT INTO ai_provider_credentials (id, organisation_id, key_version, nonce, ciphertext, auth_tag, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        id,
        org.organisationId,
        sealed.keyVersion,
        sealed.nonce,
        sealed.ciphertext,
        sealed.authTag,
        org.ownerId,
      ],
    );
    return id;
  }
  const check = (aiKeys?: string) =>
    checkMigrate({ url: t.url('ce_migrate'), env: deployEnv(aiKeys) });

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.pool('ce_migrate').query('DELETE FROM ai_provider_credentials');
    await storeKey(s.acme, ring1);
    await storeKey(s.globex, ring1);
  });

  it('passes with the version every stored key uses', async () => {
    expect(await check(`1:${v1}`)).toEqual([]);
  });

  it('fails when AI_KEY_ENCRYPTION_KEYS is missing', async () => {
    expect(await check()).toContain('AI_KEY_ENCRYPTION_KEYS');
  });

  it('fails on a malformed value without printing it', async () => {
    const value = `1:${randomBytes(8).toString('base64')}`;
    const problems = await check(value);
    expect(problems.join(' ')).toMatch(/AI_KEY_ENCRYPTION_KEYS/);
    expect(problems.join(' ')).not.toContain(value.slice(2));
  });

  it('fails naming a version a stored key uses that is not listed', async () => {
    const problems = await check(`2:${keyB64()}`);
    expect(problems.join(' ')).toMatch(/version 1/);
  });

  it('fails naming a listed version that cannot open a stored key', async () => {
    const problems = await check(`1:${keyB64()}`);
    expect(problems.join(' ')).toMatch(/version 1.*cannot open/);
    expect(problems.join(' ')).not.toContain(PLAIN);
  });

  it('migrate itself stops before running when the stored keys cannot be opened', async () => {
    await expect(runMigrate({ url: t.url('ce_migrate'), env: {} })).rejects.toThrow(
      /AI_KEY_ENCRYPTION_KEYS/,
    );
    await expect(
      runMigrate({ url: t.url('ce_migrate'), env: { AI_KEY_ENCRYPTION_KEYS: `1:${v1}` } }),
    ).resolves.toBeUndefined();
  });

  it('reseals every key with the highest version and reports keys per version (W6)', async () => {
    const v2 = keyB64();
    const lines: string[] = [];
    const counts = await resealAiKeys({
      url: t.url('ce_migrate'),
      keys: `2:${v2},1:${v1}`,
      print: (l) => void lines.push(l),
    });
    expect(counts).toEqual({ 2: 2 });
    expect(lines.join('\n')).toMatch(/version 2: 2/);
    expect(lines.join('\n')).not.toContain(PLAIN);
    // Version 1 can now be removed: everything opens with version 2 alone.
    expect(await check(`2:${v2}`)).toEqual([]);
    const ring2 = parseKeyring(`2:${v2}`);
    const { rows } = await t
      .pool('ce_migrate')
      .query(
        'SELECT id, organisation_id, key_version, nonce, ciphertext, auth_tag FROM ai_provider_credentials',
      );
    for (const r of rows)
      expect(
        openKey(
          ring2,
          {
            keyVersion: r.key_version,
            nonce: r.nonce,
            ciphertext: r.ciphertext,
            authTag: r.auth_tag,
          },
          { organisationId: r.organisation_id, credentialId: r.id },
        ),
      ).toEqual({ ok: true, key: PLAIN });
    // Running it again changes nothing.
    expect(
      await resealAiKeys({ url: t.url('ce_migrate'), keys: `2:${v2}`, print: () => undefined }),
    ).toEqual({
      2: 2,
    });
  });

  it('leaves a key it cannot open on its version, so the report shows it', async () => {
    await storeKey(s.acme, parseKeyring(`1:${keyB64()}`));
    const counts = await resealAiKeys({
      url: t.url('ce_migrate'),
      keys: `2:${keyB64()},1:${v1}`,
      print: () => undefined,
    });
    expect(counts).toEqual({ 1: 1, 2: 2 });
  });
});

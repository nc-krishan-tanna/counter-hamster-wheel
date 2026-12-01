/**
 * Key rotation (W6; security design, Rotation): re-seals every stored provider key with the
 * highest version in `AI_KEY_ENCRYPTION_KEYS`, as the owner role (ce_migrate), then prints how
 * many keys each version still seals. The operator removes an old version once its count is 0.
 * Safe to re-run. A key that cannot be opened is left as it is and stays in its version's count.
 * Run from the `migrate` image:
 *   docker compose ... run --rm --no-deps migrate node db/src/reseal-ai-keys.ts
 */
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { openKey, parseKeyring, sealKey } from './ai-key-seal.ts';
import type { Database } from './schema.ts';

export async function resealAiKeys(input: {
  url: string;
  keys: string | undefined;
  print?: (line: string) => void;
}): Promise<Record<number, number>> {
  const ring = parseKeyring(input.keys);
  const print = input.print ?? ((line: string) => console.log(line));
  const db = new Kysely<Database>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: input.url, max: 1 }) }),
  });
  try {
    const rows = await db
      .selectFrom('ai_provider_credentials')
      .select(['id', 'organisation_id', 'key_version', 'nonce', 'ciphertext', 'auth_tag'])
      .where('key_version', '<>', ring.current)
      .execute();
    let skipped = 0;
    for (const r of rows) {
      const at = { organisationId: r.organisation_id, credentialId: r.id };
      const opened = openKey(
        ring,
        {
          keyVersion: r.key_version,
          nonce: r.nonce,
          ciphertext: r.ciphertext,
          authTag: r.auth_tag,
        },
        at,
      );
      if (!opened.ok) {
        skipped += 1;
        continue;
      }
      const sealed = sealKey(ring, opened.key, at);
      await db
        .updateTable('ai_provider_credentials')
        .set({
          key_version: sealed.keyVersion,
          nonce: sealed.nonce,
          ciphertext: sealed.ciphertext,
          auth_tag: sealed.authTag,
        })
        .where('id', '=', r.id)
        .where('key_version', '=', r.key_version)
        .execute();
    }
    const counts = await db
      .selectFrom('ai_provider_credentials')
      .select(['key_version', (eb) => eb.fn.countAll<string>().as('n')])
      .groupBy('key_version')
      .orderBy('key_version', 'desc')
      .execute();
    const report = Object.fromEntries(counts.map((c) => [c.key_version, Number(c.n)]));
    for (const c of counts) print(`version ${c.key_version}: ${c.n} keys`);
    if (skipped > 0) print(`${skipped} keys could not be opened and were left as they are`);
    return report;
  } finally {
    await db.destroy();
  }
}

if (import.meta.main) {
  const url = process.env.DATABASE_URL_MIGRATE;
  if (!url) {
    console.error('reseal-ai-keys: missing DATABASE_URL_MIGRATE');
    process.exit(1);
  }
  resealAiKeys({ url, keys: process.env.AI_KEY_ENCRYPTION_KEYS }).then(
    () => process.exit(0),
    (error: unknown) => {
      // The message only: never a connection string or a key.
      console.error('reseal-ai-keys failed:', error instanceof Error ? error.message : 'unknown');
      process.exit(1);
    },
  );
}

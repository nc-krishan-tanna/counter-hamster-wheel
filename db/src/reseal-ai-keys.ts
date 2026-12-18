/**
 * Key rotation (W6; security design, Rotation): re-seals every stored provider key with the
 * highest version in `AI_KEY_ENCRYPTION_KEYS`, as the owner role (ce_migrate), then prints how
 * many keys each version still seals. The operator removes an old version once its count is 0.
 * Safe to re-run. A key that cannot be opened is left as it is and stays in its version's count.
 * Run from the `migrate` image:
 *   docker compose ... run --rm --no-deps migrate node db/src/reseal-ai-keys.ts
 */
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import {
  openKey,
  parseKeyring,
  sealedFromJson,
  sealedToJson,
  sealKey,
  type Keyring,
  type SealedJson,
} from './ai-key-seal.ts';
import type { Database } from './schema.ts';

/**
 * U8 (NFR5.3): connection credentials, push signing secrets and (U16) chat app keys, sealed as jsonb with the
 * bindings `connection:<id>`, `push:<id>` and `<linkId>`. Returns how many could not be opened.
 */
async function resealJsonColumns(db: Kysely<Database>, ring: Keyring): Promise<number> {
  let skipped = 0;
  const columns = [
    {
      table: 'connections',
      id: 'connection_id',
      column: 'sealed_credentials',
      prefix: 'connection:',
    },
    { table: 'push_subscriptions', id: 'connection_id', column: 'sealed_secret', prefix: 'push:' },
    // U16 (SD4): chat app keys are bound to the bare link id.
    {
      table: 'chat_workspace_links',
      id: 'chat_workspace_link_id',
      column: 'sealed_credentials',
      prefix: '',
    },
  ] as const;
  for (const c of columns) {
    const { rows } = await sql<{ id: string; organisation_id: string; sealed: SealedJson }>`
      SELECT ${sql.ref(c.id)} AS id, organisation_id, ${sql.ref(c.column)} AS sealed
        FROM ${sql.table(c.table)}
       WHERE ${sql.ref(c.column)} IS NOT NULL
         AND (${sql.ref(c.column)}->>'keyVersion')::int <> ${ring.current}
    `.execute(db);
    for (const r of rows) {
      const at = { organisationId: r.organisation_id, credentialId: `${c.prefix}${r.id}` };
      const opened = openKey(ring, sealedFromJson(r.sealed), at);
      if (!opened.ok) {
        skipped += 1;
        continue;
      }
      await sql`
        UPDATE ${sql.table(c.table)} SET ${sql.ref(c.column)} = ${JSON.stringify(sealedToJson(sealKey(ring, opened.key, at)))}::jsonb
         WHERE ${sql.ref(c.id)} = ${r.id} AND (${sql.ref(c.column)}->>'keyVersion')::int = ${r.sealed.keyVersion}
      `.execute(db);
    }
  }
  return skipped;
}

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
    skipped += await resealJsonColumns(db, ring);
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

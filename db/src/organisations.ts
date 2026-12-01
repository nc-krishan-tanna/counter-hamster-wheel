/**
 * Creating an organisation's own rows (BR6.2, BR5.2): the organisation, its default settings and
 * its extraction service account, in the caller's transaction, so all exist or none does. Shared by
 * hosted sign-up (api, as ce_api), self-hosted first start and the seed (migrate, as ce_migrate).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import { defaultKeyHasher } from '@better-auth/api-key';
import type { Database } from './schema.ts';

export async function createOrganisationRows(
  trx: Transaction<Database>,
  input: { name: string; address: string; hostingRegion?: string | null },
): Promise<{ organisationId: string; extractionAccountId: string }> {
  const { organisation_id } = await trx
    .insertInto('organisations')
    .values({
      name: input.name,
      address: input.address,
      hosting_region: input.hostingRegion ?? null,
    })
    .returning('organisation_id')
    .executeTakeFirstOrThrow();
  // Row-level security: the rest belongs to the new organisation.
  await sql`SELECT set_config('app.organisation_id', ${organisation_id}::text, true)`.execute(trx);
  await trx.insertInto('organisation_settings').values({ organisation_id }).execute();

  // The extraction account's key is never shown or used as a token: the worker acts as this
  // account through its system credential (contract C1), so the stored hash is of a discarded value.
  const extractionAccountId = randomUUID();
  const apiKeyId = randomUUID();
  const now = new Date();
  await trx
    .insertInto('apikey')
    .values({
      id: apiKeyId,
      configId: 'default',
      name: `${input.name} extraction`,
      start: null,
      referenceId: extractionAccountId,
      prefix: null,
      key: await defaultKeyHasher(randomBytes(32).toString('base64url')),
      enabled: false,
      rateLimitEnabled: false,
      requestCount: 0,
      createdAt: now,
      updatedAt: now,
    })
    .execute();
  await trx
    .insertInto('service_accounts')
    .values({
      service_account_id: extractionAccountId,
      organisation_id,
      name: 'Extraction',
      role: 'Contributor',
      purpose: 'extraction',
      api_key_id: apiKeyId,
    })
    .execute();
  return { organisationId: organisation_id, extractionAccountId };
}

/** Runs `createOrganisationRows` in its own transaction. */
export function createOrganisation(
  db: Kysely<Database>,
  input: { name: string; address: string; hostingRegion?: string | null },
) {
  return db.transaction().execute((trx) => createOrganisationRows(trx, input));
}

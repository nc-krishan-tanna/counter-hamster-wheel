/**
 * U4 data access: the organisation's model settings and its sealed provider keys, always inside
 * `withOrganisation` (row-level security), with parameters only. Reads of the settings carry each
 * key's status (set when, needs re-entry), never its sealed parts (BR2.1).
 */
import type { AiConnection, AiModelStatus, AiProvider } from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';
import type { ConnectionTestResult } from './types.ts';

export interface ChoiceRow {
  connection: AiConnection;
  provider: AiProvider | null;
  endpoint: string | null;
  model: string;
  credentialId: string | null;
}

export interface KeyStatus {
  setAt: Date;
  needsReentry: boolean;
}

export interface ConfigRow {
  main: ChoiceRow;
  light: ChoiceRow | null;
  status: AiModelStatus;
  lastTestedAt: Date | null;
  lastTestResult: ConnectionTestResult | null;
  updatedBy: string;
  updatedAt: Date;
  /** By credential id: only the credentials this config uses. */
  keys: Record<string, KeyStatus>;
}

export interface SealedCredential {
  id: string;
  keyVersion: number;
  nonce: Buffer;
  ciphertext: Buffer;
  authTag: Buffer;
}

const choice = (
  connection: AiConnection | null,
  provider: AiProvider | null,
  endpoint: string | null,
  model: string | null,
  credentialId: string | null,
): ChoiceRow | null =>
  connection && model ? { connection, provider, endpoint, model, credentialId } : null;

export async function getConfig(trx: OrgTransaction): Promise<ConfigRow | undefined> {
  const row = await trx.selectFrom('ai_model_configs').selectAll().executeTakeFirst();
  if (!row) return undefined;
  const ids = [row.main_credential_id, row.light_credential_id].filter((id) => id !== null);
  const keys =
    ids.length === 0
      ? []
      : await trx
          .selectFrom('ai_provider_credentials')
          .select(['id', 'created_at', 'needs_reentry'])
          .where('id', 'in', ids)
          .execute();
  return {
    main: {
      connection: row.main_connection,
      provider: row.main_provider,
      endpoint: row.main_endpoint,
      model: row.main_model,
      credentialId: row.main_credential_id,
    },
    light: choice(
      row.light_connection,
      row.light_provider,
      row.light_endpoint,
      row.light_model,
      row.light_credential_id,
    ),
    status: row.status,
    lastTestedAt: row.last_tested_at,
    lastTestResult: (row.last_test_result as ConnectionTestResult | null) ?? null,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
    keys: Object.fromEntries(
      keys.map((k) => [k.id, { setAt: k.created_at, needsReentry: k.needs_reentry }]),
    ),
  };
}

export async function getSealedCredential(
  trx: OrgTransaction,
  id: string,
): Promise<SealedCredential | undefined> {
  return trx
    .selectFrom('ai_provider_credentials')
    .select(['id', 'key_version as keyVersion', 'nonce', 'ciphertext', 'auth_tag as authTag'])
    .where('id', '=', id)
    .executeTakeFirst();
}

export async function insertCredential(
  trx: OrgTransaction,
  c: SealedCredential & { createdBy: string },
) {
  await trx
    .insertInto('ai_provider_credentials')
    .values({
      id: c.id,
      organisation_id: currentOrganisation(),
      key_version: c.keyVersion,
      nonce: c.nonce,
      ciphertext: c.ciphertext,
      auth_tag: c.authTag,
      created_by: c.createdBy,
    })
    .execute();
}

/**
 * Writes the settings as untested (BR1.5, BR1.6), then deletes every credential they no longer
 * use, in the caller's transaction, so a replaced key is gone with the save (BR2.4).
 */
export async function saveConfig(
  trx: OrgTransaction,
  s: { main: ChoiceRow; light: ChoiceRow | null; updatedBy: string },
) {
  const values = {
    main_connection: s.main.connection,
    main_provider: s.main.provider,
    main_endpoint: s.main.endpoint,
    main_model: s.main.model,
    main_credential_id: s.main.credentialId,
    light_connection: s.light?.connection ?? null,
    light_provider: s.light?.provider ?? null,
    light_endpoint: s.light?.endpoint ?? null,
    light_model: s.light?.model ?? null,
    light_credential_id: s.light?.credentialId ?? null,
    status: 'untested' as const,
    updated_by: s.updatedBy,
    updated_at: new Date(),
  };
  await trx
    .insertInto('ai_model_configs')
    .values({ organisation_id: currentOrganisation(), ...values })
    .onConflict((oc) => oc.column('organisation_id').doUpdateSet(values))
    .execute();
  const keep = [s.main.credentialId, s.light?.credentialId].filter((id) => id != null);
  let q = trx.deleteFrom('ai_provider_credentials');
  if (keep.length > 0) q = q.where('id', 'not in', keep);
  await q.execute();
}

export async function recordTest(
  trx: OrgTransaction,
  status: Exclude<AiModelStatus, 'untested'>,
  result: ConnectionTestResult,
) {
  await trx
    .updateTable('ai_model_configs')
    .set({ status, last_tested_at: new Date(), last_test_result: JSON.stringify(result) })
    .execute();
}

/** Deletes the settings and every key (BR2.4, W5). */
export async function removeConfig(trx: OrgTransaction) {
  await trx.deleteFrom('ai_model_configs').execute();
  await trx.deleteFrom('ai_provider_credentials').execute();
}

/**
 * BR2.3 (R-02): marks one credential by id, outside any save, so a key replaced since the failing
 * call is never marked. Returns how many rows changed (0 or 1).
 */
export async function markNeedsReentry(trx: OrgTransaction, credentialId: string) {
  const r = await trx
    .updateTable('ai_provider_credentials')
    .set({ needs_reentry: true })
    .where('id', '=', credentialId)
    .executeTakeFirst();
  return Number(r.numUpdatedRows);
}

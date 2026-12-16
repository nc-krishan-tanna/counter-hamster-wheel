/**
 * U8 fixture (unit-test instructions): U7's fixture (seeded acme and globex, the real C3 job
 * queue on the test database and U7's real `Notify`) plus helpers that arrange connector kinds,
 * connections, source documents and versions as the superuser. `withGarage` adds a real Garage
 * container (`dxflrs/garage:v2.1.0`) with a bucket and a key limited to it.
 */
import { randomUUID } from 'node:crypto';
import { startGarage, type GarageInfo } from '../../../test/garage.ts';
import { u7Fixture, type U7Fixture } from '../notifications/setup.ts';
import type { OrgName } from '../u2-fixture.ts';

export const TEST_KIND = 'test-fixture';

export interface ConnectionFields {
  kindId?: string;
  state?: 'active' | 'disabled' | 'removed';
  health?: 'waiting-first-sync' | 'ok' | 'retrying' | 'failed';
  failureKind?: 'access' | 'passing' | 'connector-unavailable' | null;
  account?: string | null;
  scopes?: { scopeId: string; kind: string; label: string }[];
  nextCheckAt?: Date | null;
  pushActive?: boolean;
  failedSince?: Date | null;
  sealedCredentials?: object | null;
  cursor?: string | null;
}

export interface U8Fixture extends U7Fixture {
  garage?: GarageInfo;
  /** Upserts an install-wide connector kind (available, webhook push unless told otherwise). */
  kind(
    kindId?: string,
    o?: { pushMode?: 'none' | 'webhook' | 'listen'; status?: 'available' | 'refused' },
  ): Promise<string>;
  connection(org: OrgName, o?: ConnectionFields): Promise<string>;
  uploadConnection(org: OrgName): Promise<string>;
  document(
    org: OrgName,
    connectionId: string,
    o?: { externalId?: string; status?: string; uploadedBy?: string; uploadObjectRef?: string },
  ): Promise<string>;
  docVersion(
    org: OrgName,
    sourceDocumentId: string,
    o: {
      n: number;
      hash?: string;
      textRef?: string | null;
      rawRef?: string | null;
      storedAt?: Date;
      textExpiresAt?: Date | null;
      releasedAt?: Date | null;
    },
  ): Promise<void>;
  /** One row by key, read as the superuser. */
  row(table: string, where: Record<string, unknown>): Promise<Record<string, unknown> | undefined>;
  /** Empties U8's organisation tables (but keeps the upload connections) and U8's job queues. */
  resetIngestion(): Promise<void>;
}

const U8_JOBS = [
  'connection.sync',
  'connection.push-setup',
  'connection.listen',
  'upload.process',
  'source.remove-content',
  'source.purge-raw',
  'source.retention',
  'source.orphan-cleanup',
  'content.changed',
  'content.backfill',
  'extraction.backlog-check',
  'export.scan',
  'export.import',
];

export async function u8Fixture(o: { garage?: boolean } = {}): Promise<U8Fixture> {
  const f = await u7Fixture();
  const garage = o.garage ? await startGarage() : undefined;
  const orgId = (org: OrgName) => f.s[org].organisationId;
  return {
    ...f,
    garage,
    async kind(kindId = TEST_KIND, k = {}) {
      await f.su(
        `INSERT INTO connector_kinds (kind_id, display_name, contract_version, status, scope_kinds, credential_fields, push_mode)
         VALUES ($1, $1, 1, $2, '{folder,channel}', '[{"name":"token","label":"Token","secret":true}]', $3)
         ON CONFLICT (kind_id) DO UPDATE SET status = EXCLUDED.status, push_mode = EXCLUDED.push_mode, refused_reason = NULL`,
        [kindId, k.status ?? 'available', k.pushMode ?? 'webhook'],
      );
      return kindId;
    },
    async connection(org, c = {}) {
      const { rows } = await f.su(
        `INSERT INTO connections (organisation_id, kind_id, display_name, external_account_id, state, health, failure_kind,
                                  scopes, next_check_at, push_active, failed_since, sealed_credentials, cursor, created_by)
         VALUES ($1, $2, 'Generated connection', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING connection_id`,
        [
          orgId(org),
          c.kindId ?? TEST_KIND,
          c.account === undefined ? `acct-${randomUUID()}` : c.account,
          c.state ?? 'active',
          c.health ?? 'waiting-first-sync',
          c.failureKind ?? null,
          JSON.stringify(
            c.scopes ?? [{ scopeId: 'folder-1', kind: 'folder', label: 'Generated folder' }],
          ),
          c.nextCheckAt === undefined ? null : c.nextCheckAt,
          c.pushActive ?? false,
          c.failedSince ?? null,
          c.sealedCredentials ? JSON.stringify(c.sealedCredentials) : null,
          c.cursor ?? null,
          f.s[org].ownerId,
        ],
      );
      return rows[0]!.connection_id as string;
    },
    async uploadConnection(org) {
      const { rows } = await f.su(
        `SELECT connection_id FROM connections WHERE organisation_id = $1 AND kind_id = 'upload'`,
        [orgId(org)],
      );
      return rows[0]!.connection_id as string;
    },
    async document(org, connectionId, d = {}) {
      const { rows } = await f.su(
        `INSERT INTO source_documents (organisation_id, connection_id, external_id, kind, title, source_timestamp, status, uploaded_by, upload_object_ref)
         VALUES ($1, $2, $3, 'document', 'Generated document', now(), $4, $5, $6) RETURNING source_document_id`,
        [
          orgId(org),
          connectionId,
          d.externalId ?? `ext-${randomUUID()}`,
          d.status ?? 'active',
          d.uploadedBy ?? null,
          d.uploadObjectRef ?? null,
        ],
      );
      return rows[0]!.source_document_id as string;
    },
    async docVersion(org, sourceDocumentId, v) {
      const hash = v.hash ?? `hash-${v.n}-${randomUUID()}`;
      await f.su(
        `INSERT INTO source_document_versions (source_document_id, organisation_id, version_number, content_hash, text_ref,
                                               raw_content_ref, excerpt_index, text_length, changed_at, stored_at, text_expires_at, released_at)
         VALUES ($1, $2, $3, $4, $5, $6, '[]', 10, now(), $7, $8, $9)`,
        [
          sourceDocumentId,
          orgId(org),
          v.n,
          hash,
          v.textRef === undefined
            ? `${orgId(org)}/docs/${sourceDocumentId}/${v.n}/text`
            : v.textRef,
          v.rawRef ?? null,
          v.storedAt ?? new Date(),
          v.textExpiresAt ?? null,
          v.releasedAt ?? null,
        ],
      );
      await f.su(
        `UPDATE source_documents SET current_version = $2, current_content_hash = $3 WHERE source_document_id = $1`,
        [sourceDocumentId, v.n, hash],
      );
    },
    async row(table, where) {
      const keys = Object.keys(where);
      const { rows } = await f.su(
        `SELECT * FROM ${table} WHERE ${keys.map((k, i) => `${k} = $${i + 1}`).join(' AND ')}`,
        Object.values(where),
      );
      return rows[0];
    },
    async resetIngestion() {
      await f.su(`DELETE FROM source_document_versions`);
      await f.su(`DELETE FROM source_documents`);
      await f.su(`DELETE FROM sync_runs`);
      await f.su(`DELETE FROM push_subscriptions`);
      await f.su(`DELETE FROM connections WHERE kind_id <> 'upload'`);
      await f.su(`DELETE FROM connector_kind_breakers`);
      await f.su(`DELETE FROM rate_limit_counters`);
      await f.su(`DELETE FROM notifications`);
      await f.su(`DELETE FROM pgboss.job WHERE name = ANY($1)`, [U8_JOBS]);
    },
    async close() {
      await garage?.stop();
      await f.close();
    },
  };
}

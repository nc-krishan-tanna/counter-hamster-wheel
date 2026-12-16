/**
 * U8 data access (entities.md; scalability design, run guard; performance design, hot paths).
 * Kysely with bound values only, every statement inside the caller's `withOrganisation`
 * transaction, so row-level security limits it to that organisation (NFR14.1). The install-wide
 * tables (`connector_kinds`, `connector_kind_breakers`) are joined for reading only here.
 */
import { sql } from 'kysely';
import type {
  ConnectionHealth,
  ConnectionState,
  ExcerptEntry,
  FailureKind,
  ScopeSelection,
  SealedJson,
  SourceDocumentKind,
  SyncTrigger,
  UnreadableReason,
} from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';

/** Ten minutes: a run's claim on its connection (scalability design). */
export const RUN_CLAIM_MS = 10 * 60_000;
/** Reliability design NFR10.6: clean-up and removal work in batches of 200. */
export const BATCH = 200;

export interface ConnectionView {
  connectionId: string;
  kindId: string;
  displayName: string;
  externalAccountId: string | null;
  scopes: ScopeSelection[];
  state: ConnectionState;
  health: ConnectionHealth;
  failureKind: FailureKind | null;
  lastError: { code: string; message: string } | null;
  lastSyncAt: Date | null;
  failingOverAnHour: boolean;
  providerUnavailable: boolean;
  pushActive: boolean;
  builtIn: boolean;
  /** Security design, Never out: which credential fields are set, never their values. */
  credentialFieldsSet: string[];
  createdAt: Date;
}

export interface ConnectionRow {
  connectionId: string;
  organisationId: string;
  kindId: string;
  displayName: string;
  externalAccountId: string | null;
  sealedCredentials: SealedJson | null;
  scopes: ScopeSelection[];
  state: ConnectionState;
  health: ConnectionHealth;
  failureKind: FailureKind | null;
  consecutiveFailures: number;
  failedSince: Date | null;
  lastSyncAt: Date | null;
  cursor: string | null;
  pushActive: boolean;
  builtIn: boolean;
  pushMode: 'none' | 'webhook' | 'listen';
  syncTrigger: SyncTrigger | null;
}

export async function insertConnection(
  trx: OrgTransaction,
  c: {
    kindId: string;
    displayName: string;
    externalAccountId: string | null;
    sealedCredentials: SealedJson | null;
    createdBy: string;
    connectionId?: string;
  },
): Promise<string> {
  const row = await trx
    .insertInto('connections')
    .values({
      ...(c.connectionId ? { connection_id: c.connectionId } : {}),
      organisation_id: currentOrganisation(),
      kind_id: c.kindId,
      display_name: c.displayName,
      external_account_id: c.externalAccountId,
      sealed_credentials: c.sealedCredentials ? JSON.stringify(c.sealedCredentials) : null,
      created_by: c.createdBy,
    })
    .returning('connection_id')
    .executeTakeFirstOrThrow();
  return row.connection_id;
}

/** BR4.4, AC1.9.3: health, last good sync, error, the hour flag and the breaker flag, in SQL. */
export async function listConnections(trx: OrgTransaction, now: Date): Promise<ConnectionView[]> {
  const rows = await trx
    .selectFrom('connections as c')
    .innerJoin('connector_kinds as k', 'k.kind_id', 'c.kind_id')
    .leftJoin('connector_kind_breakers as b', 'b.kind_id', 'c.kind_id')
    .select([
      'c.connection_id as connectionId',
      'c.kind_id as kindId',
      'c.display_name as displayName',
      'c.external_account_id as externalAccountId',
      'c.scopes',
      'c.state',
      'c.health',
      'c.failure_kind as failureKind',
      'c.last_error_code as lastErrorCode',
      'c.last_error_message as lastErrorMessage',
      'c.last_sync_at as lastSyncAt',
      'c.push_active as pushActive',
      'k.built_in as builtIn',
      'c.created_at as createdAt',
      sql<boolean>`c.health = 'failed' AND c.failed_since < ${now}::timestamptz - interval '60 minutes'`.as(
        'failingOverAnHour',
      ),
      sql<boolean>`coalesce(b.open_until > ${now}::timestamptz, false)`.as('providerUnavailable'),
      sql<string[]>`CASE WHEN c.sealed_credentials IS NULL THEN '{}'::text[]
        ELSE ARRAY(SELECT f->>'name' FROM jsonb_array_elements(k.credential_fields) f) END`.as(
        'credentialFieldsSet',
      ),
    ])
    .where('c.state', '<>', 'removed')
    .orderBy('c.created_at')
    .orderBy('c.connection_id')
    .execute();
  return rows.map(({ lastErrorCode, lastErrorMessage, ...r }) => ({
    ...r,
    lastError: lastErrorCode ? { code: lastErrorCode, message: lastErrorMessage ?? '' } : null,
  }));
}

export async function getConnection(
  trx: OrgTransaction,
  connectionId: string,
): Promise<ConnectionRow | undefined> {
  return trx
    .selectFrom('connections as c')
    .innerJoin('connector_kinds as k', 'k.kind_id', 'c.kind_id')
    .select([
      'c.connection_id as connectionId',
      'c.organisation_id as organisationId',
      'c.kind_id as kindId',
      'c.display_name as displayName',
      'c.external_account_id as externalAccountId',
      'c.sealed_credentials as sealedCredentials',
      'c.scopes',
      'c.state',
      'c.health',
      'c.failure_kind as failureKind',
      'c.consecutive_failures as consecutiveFailures',
      'c.failed_since as failedSince',
      'c.last_sync_at as lastSyncAt',
      'c.cursor',
      'c.push_active as pushActive',
      'k.built_in as builtIn',
      'k.push_mode as pushMode',
      'c.sync_trigger as syncTrigger',
    ])
    .where('c.connection_id', '=', connectionId)
    .executeTakeFirst();
}

export interface ConnectionPatch {
  displayName?: string;
  scopes?: ScopeSelection[];
  state?: ConnectionState;
  sealedCredentials?: SealedJson | null;
  externalAccountId?: string | null;
  cursor?: string | null;
  health?: ConnectionHealth;
  pushActive?: boolean;
}

export async function updateConnection(
  trx: OrgTransaction,
  connectionId: string,
  p: ConnectionPatch,
) {
  await trx
    .updateTable('connections')
    .set({
      ...(p.displayName !== undefined ? { display_name: p.displayName } : {}),
      ...(p.scopes !== undefined ? { scopes: JSON.stringify(p.scopes) } : {}),
      ...(p.state !== undefined ? { state: p.state } : {}),
      ...(p.sealedCredentials !== undefined
        ? {
            sealed_credentials: p.sealedCredentials ? JSON.stringify(p.sealedCredentials) : null,
          }
        : {}),
      ...(p.externalAccountId !== undefined ? { external_account_id: p.externalAccountId } : {}),
      ...(p.cursor !== undefined ? { cursor: p.cursor } : {}),
      ...(p.health !== undefined ? { health: p.health } : {}),
      ...(p.pushActive !== undefined ? { push_active: p.pushActive } : {}),
    })
    .where('connection_id', '=', connectionId)
    .execute();
}

/** BR2.7: removed is final; the content-removal job deletes credentials and content after. */
export async function markRemoved(trx: OrgTransaction, connectionId: string) {
  await trx
    .updateTable('connections')
    .set({ state: 'removed', removed_at: sql`now()`, sync_pending: false, push_active: false })
    .where('connection_id', '=', connectionId)
    .execute();
}

// ---------- run guard (scalability design) ----------

/** True when this call flipped `sync_pending`: only then is a job enqueued. */
export async function requestSync(
  trx: OrgTransaction,
  connectionId: string,
  trigger: SyncTrigger,
): Promise<boolean> {
  const row = await trx
    .updateTable('connections')
    .set({ sync_pending: true, sync_trigger: trigger })
    .where('connection_id', '=', connectionId)
    .where('sync_pending', '=', false)
    .where('state', '=', 'active')
    .returning('connection_id')
    .executeTakeFirst();
  return row !== undefined;
}

/** Claims the connection for one run when no other run holds it; clears `sync_pending`. */
export async function claimRun(trx: OrgTransaction, connectionId: string, now: Date) {
  const row = await trx
    .updateTable('connections')
    .set({
      sync_pending: false,
      sync_running_until: new Date(now.getTime() + RUN_CLAIM_MS),
      last_attempt_at: now,
    })
    .where('connection_id', '=', connectionId)
    .where((eb) =>
      eb.or([eb('sync_running_until', 'is', null), eb('sync_running_until', '<', now)]),
    )
    .returning('connection_id')
    .executeTakeFirst();
  return row !== undefined;
}

/** U13 NFR10.12: extends a claim still held; false when it was released or lapsed. */
export async function renewRun(trx: OrgTransaction, connectionId: string, now: Date) {
  const row = await trx
    .updateTable('connections')
    .set({ sync_running_until: new Date(now.getTime() + RUN_CLAIM_MS) })
    .where('connection_id', '=', connectionId)
    .where('sync_running_until', '>=', now)
    .returning('connection_id')
    .executeTakeFirst();
  return row !== undefined;
}

export async function releaseRun(trx: OrgTransaction, connectionId: string) {
  await trx
    .updateTable('connections')
    .set({ sync_running_until: null })
    .where('connection_id', '=', connectionId)
    .execute();
}

// ---------- sync runs (entities SyncRun) ----------

export async function insertSyncRun(
  trx: OrgTransaction,
  connectionId: string,
  trigger: SyncTrigger,
): Promise<string> {
  const row = await trx
    .insertInto('sync_runs')
    .values({ organisation_id: currentOrganisation(), connection_id: connectionId, trigger })
    .returning('sync_run_id')
    .executeTakeFirstOrThrow();
  return row.sync_run_id;
}

export function getSyncRun(trx: OrgTransaction, syncRunId: string) {
  return trx
    .selectFrom('sync_runs')
    .select([
      'sync_run_id as syncRunId',
      'connection_id as connectionId',
      'trigger',
      'started_at as startedAt',
      'finished_at as finishedAt',
    ])
    .where('sync_run_id', '=', syncRunId)
    .executeTakeFirst();
}

export async function finishSyncRun(
  trx: OrgTransaction,
  syncRunId: string,
  r: {
    outcome: 'ok' | 'partial' | 'failed';
    seen: number;
    changed: number;
    skipped: number;
    errorCode: string | null;
  },
) {
  await trx
    .updateTable('sync_runs')
    .set({
      finished_at: sql`now()`,
      outcome: r.outcome,
      documents_seen: r.seen,
      documents_changed: r.changed,
      documents_skipped: r.skipped,
      error_code: r.errorCode,
    })
    .where('sync_run_id', '=', syncRunId)
    .where('finished_at', 'is', null)
    .execute();
}

// ---------- pages (BR3.5 to BR3.7) ----------

export interface KnownDocument {
  sourceDocumentId: string;
  currentContentHash: string | null;
  currentVersion: number | null;
}

/** Performance design: one indexed query per page. */
export async function checkPage(
  trx: OrgTransaction,
  connectionId: string,
  externalIds: readonly string[],
): Promise<Map<string, KnownDocument>> {
  if (externalIds.length === 0) return new Map();
  const rows = await trx
    .selectFrom('source_documents')
    .select(['external_id', 'source_document_id', 'current_content_hash', 'current_version'])
    .where('connection_id', '=', connectionId)
    .where('external_id', 'in', [...externalIds])
    .execute();
  return new Map(
    rows.map((r) => [
      r.external_id,
      {
        sourceDocumentId: r.source_document_id,
        currentContentHash: r.current_content_hash,
        currentVersion: r.current_version,
      },
    ]),
  );
}

export interface DocumentMetadata {
  kind: SourceDocumentKind;
  title: string;
  url: string | null;
  author: string | null;
  sourceTimestamp: Date;
}

export type PageChange =
  | {
      type: 'store';
      contentHash: string;
      textRef: string;
      rawRef: string | null;
      excerptIndex: ExcerptEntry[];
      textLength: number;
      textExpiresAt: Date | null;
      mediaType?: string | null;
      byteSize?: number | null;
    }
  | { type: 'unchanged' }
  | { type: 'delete' };

export interface PageEntry {
  externalId: string;
  /** The id page check assigned; a document that already exists keeps its own. */
  sourceDocumentId: string;
  scopeId: string | null;
  metadata: DocumentMetadata;
  change: PageChange;
}

export interface ChangedVersion {
  sourceDocumentId: string;
  versionNumber: number;
  contentHash: string;
  changedAt: Date;
}

/**
 * BR3.5, BR3.6, BR3.7: writes one page's documents and versions, and the cursor, in the caller's
 * transaction. Versions are keyed by hash, so a repeated page writes nothing new and returns no
 * changed version. A hash the document had before (A, B, A) points it back at that version.
 */
export async function commitPage(
  trx: OrgTransaction,
  page: { connectionId: string; entries: readonly PageEntry[]; nextCursor?: string | null },
): Promise<{ changed: ChangedVersion[] }> {
  const changed: ChangedVersion[] = [];
  for (const e of page.entries) {
    if (e.change.type === 'delete') {
      await trx
        .updateTable('source_documents')
        .set({
          status: 'deleted-at-source',
          deleted_at_source_at: sql`coalesce(deleted_at_source_at, now())`,
          last_seen_at: sql`now()`,
        })
        .where('connection_id', '=', page.connectionId)
        .where('external_id', '=', e.externalId)
        .where('status', '<>', 'deleted-at-source')
        .execute();
      continue;
    }
    const m = e.metadata;
    const doc = await trx
      .insertInto('source_documents')
      .values({
        source_document_id: e.sourceDocumentId,
        organisation_id: currentOrganisation(),
        connection_id: page.connectionId,
        external_id: e.externalId,
        scope_id: e.scopeId,
        kind: m.kind,
        title: m.title,
        url: m.url,
        author: m.author,
        source_timestamp: m.sourceTimestamp,
        status: 'active',
        last_seen_at: sql`now()`,
      })
      .onConflict((oc) =>
        oc.columns(['connection_id', 'external_id']).doUpdateSet({
          scope_id: e.scopeId,
          kind: m.kind,
          title: m.title,
          url: m.url,
          author: m.author,
          source_timestamp: m.sourceTimestamp,
          status: 'active',
          deleted_at_source_at: null,
          last_seen_at: sql`now()`,
        }),
      )
      .returning(['source_document_id', 'current_version', 'current_content_hash'])
      .executeTakeFirstOrThrow();
    const c = e.change;
    if (c.type !== 'store' || doc.current_content_hash === c.contentHash) continue;
    const next = (doc.current_version ?? 0) + 1;
    const inserted = await trx
      .insertInto('source_document_versions')
      .values({
        source_document_id: doc.source_document_id,
        organisation_id: currentOrganisation(),
        version_number: next,
        content_hash: c.contentHash,
        text_ref: c.textRef,
        text_expires_at: c.textExpiresAt,
        raw_content_ref: c.rawRef,
        excerpt_index: JSON.stringify(c.excerptIndex),
        text_length: c.textLength,
        changed_at: m.sourceTimestamp,
      })
      .onConflict((oc) => oc.doNothing())
      .returning('version_number')
      .executeTakeFirst();
    const versionNumber =
      inserted?.version_number ??
      (
        await trx
          .selectFrom('source_document_versions')
          .select('version_number')
          .where('source_document_id', '=', doc.source_document_id)
          .where('content_hash', '=', c.contentHash)
          .executeTakeFirst()
      )?.version_number;
    if (versionNumber === undefined) continue;
    await trx
      .updateTable('source_documents')
      .set({
        current_version: versionNumber,
        current_content_hash: c.contentHash,
        ...(c.mediaType !== undefined ? { media_type: c.mediaType } : {}),
        ...(c.byteSize !== undefined ? { byte_size: c.byteSize } : {}),
      })
      .where('source_document_id', '=', doc.source_document_id)
      .execute();
    if (inserted)
      changed.push({
        sourceDocumentId: doc.source_document_id,
        versionNumber,
        contentHash: c.contentHash,
        changedAt: m.sourceTimestamp,
      });
  }
  if (page.nextCursor !== undefined)
    await trx
      .updateTable('connections')
      .set({ cursor: page.nextCursor })
      .where('connection_id', '=', page.connectionId)
      .execute();
  return { changed };
}

// ---------- scheduler and clean-up (W5, W10) ----------

/**
 * BR3.1, performance design: active connections of non-built-in kinds that are due, whose kind's
 * breaker is closed, and that do not wait for an Admin (failed for access or unavailable kind).
 */
export async function dueConnections(trx: OrgTransaction, now: Date) {
  return trx
    .selectFrom('connections as c')
    .innerJoin('connector_kinds as k', 'k.kind_id', 'c.kind_id')
    .leftJoin('connector_kind_breakers as b', 'b.kind_id', 'c.kind_id')
    .select([
      'c.connection_id as connectionId',
      'c.kind_id as kindId',
      // U13 BR6.5: an export-only connection (no account) is not scheduled.
      'c.external_account_id as externalAccountId',
    ])
    .where('c.state', '=', 'active')
    .where('k.built_in', '=', false)
    .where((eb) => eb.or([eb('c.next_check_at', 'is', null), eb('c.next_check_at', '<=', now)]))
    .where((eb) =>
      eb.not(
        eb.and([
          eb('c.health', '=', 'failed'),
          eb('c.failure_kind', 'in', ['access', 'connector-unavailable']),
        ]),
      ),
    )
    .where((eb) => eb.or([eb('b.open_until', 'is', null), eb('b.open_until', '<=', now)]))
    .orderBy('c.next_check_at')
    .execute();
}

// ---------- push (W5 step 3, W6; scalability design NFR4.11) ----------

/**
 * BR3.2: active connections of push kinds whose push is missing, whose webhook expires within 24
 * hours, or whose listener stretch lapsed; not already pending, and not asked in the last hour.
 */
export async function pushSetupDue(trx: OrgTransaction, now: Date, webhooks: boolean) {
  const hourAgo = new Date(now.getTime() - 3_600_000);
  const dayAhead = new Date(now.getTime() + 86_400_000);
  const rows = await trx
    .selectFrom('connections as c')
    .innerJoin('connector_kinds as k', 'k.kind_id', 'c.kind_id')
    .leftJoin('push_subscriptions as p', 'p.connection_id', 'c.connection_id')
    .select('c.connection_id as connectionId')
    .where('c.state', '=', 'active')
    .where('k.built_in', '=', false)
    .where('k.status', '=', 'available')
    .where('k.push_mode', 'in', webhooks ? ['webhook', 'listen'] : ['listen'])
    .where('c.push_setup_pending', '=', false)
    .where((eb) =>
      eb.or([
        eb('c.push_setup_requested_at', 'is', null),
        eb('c.push_setup_requested_at', '<', hourAgo),
      ]),
    )
    .where((eb) =>
      eb.or([
        eb('c.push_active', '=', false),
        eb.and([eb('k.push_mode', '=', 'webhook'), eb('p.expires_at', '<=', dayAhead)]),
        eb.and([
          eb('k.push_mode', '=', 'listen'),
          eb.or([eb('p.listener_until', 'is', null), eb('p.listener_until', '<', now)]),
        ]),
      ]),
    )
    .execute();
  return rows.map((r) => r.connectionId);
}

/** Like `requestSync`: true when this call flipped `push_setup_pending`, so only it enqueues. */
export async function requestPushSetup(
  trx: OrgTransaction,
  connectionId: string,
  now: Date,
): Promise<boolean> {
  const row = await trx
    .updateTable('connections')
    .set({ push_setup_pending: true, push_setup_requested_at: now })
    .where('connection_id', '=', connectionId)
    .where('push_setup_pending', '=', false)
    .returning('connection_id')
    .executeTakeFirst();
  return row !== undefined;
}

export async function setPushState(
  trx: OrgTransaction,
  connectionId: string,
  p: { pushActive?: boolean; credentialsGone?: boolean },
) {
  await trx
    .updateTable('connections')
    .set({
      push_setup_pending: false,
      ...(p.pushActive !== undefined ? { push_active: p.pushActive } : {}),
      ...(p.credentialsGone ? { sealed_credentials: null } : {}),
    })
    .where('connection_id', '=', connectionId)
    .execute();
}

export function getPushSubscription(trx: OrgTransaction, connectionId: string) {
  return trx
    .selectFrom('push_subscriptions')
    .select([
      'provider_subscription_id as subscriptionId',
      'expires_at as expiresAt',
      'sealed_secret as sealedSecret',
      'listener_until as listenerUntil',
    ])
    .where('connection_id', '=', connectionId)
    .executeTakeFirst();
}

export async function upsertPushSubscription(
  trx: OrgTransaction,
  connectionId: string,
  s: {
    tokenHash: string;
    subscriptionId: string | null;
    expiresAt: Date | null;
    sealedSecret: SealedJson | null;
  },
) {
  const values = {
    token_hash: s.tokenHash,
    provider_subscription_id: s.subscriptionId,
    expires_at: s.expiresAt,
    sealed_secret: s.sealedSecret ? JSON.stringify(s.sealedSecret) : null,
  };
  // U11 NFR5.24: the pending token becomes active; another plan's pending token stays.
  const ours = sql<boolean>`push_subscriptions.pending_token_hash = ${s.tokenHash}`;
  await trx
    .insertInto('push_subscriptions')
    .values({ connection_id: connectionId, organisation_id: currentOrganisation(), ...values })
    .onConflict((oc) =>
      oc.column('connection_id').doUpdateSet({
        ...values,
        pending_token_hash: sql`CASE WHEN ${ours} THEN NULL ELSE push_subscriptions.pending_token_hash END`,
        pending_since: sql`CASE WHEN ${ours} THEN NULL ELSE push_subscriptions.pending_since END`,
      }),
    )
    .execute();
}

/**
 * U11 NFR5.24: the token of a subscribe in progress, matched for 10 minutes by the push intake.
 * The active token, subscription id and sealed secret are never touched here.
 */
export async function setPendingPushToken(
  trx: OrgTransaction,
  connectionId: string,
  tokenHash: string,
  now: Date,
) {
  const pending = { pending_token_hash: tokenHash, pending_since: now };
  await trx
    .insertInto('push_subscriptions')
    .values({ connection_id: connectionId, organisation_id: currentOrganisation(), ...pending })
    .onConflict((oc) => oc.column('connection_id').doUpdateSet(pending))
    .execute();
}

/** Clears the pending token only when it is this one; a row left with no token is deleted. */
export async function clearPendingPushToken(
  trx: OrgTransaction,
  connectionId: string,
  tokenHash: string,
) {
  await trx
    .updateTable('push_subscriptions')
    .set({ pending_token_hash: null, pending_since: null })
    .where('connection_id', '=', connectionId)
    .where('pending_token_hash', '=', tokenHash)
    .execute();
  await trx
    .deleteFrom('push_subscriptions')
    .where('connection_id', '=', connectionId)
    .where('token_hash', 'is', null)
    .where('pending_token_hash', 'is', null)
    .execute();
}

export async function setSubscriptionExpiry(
  trx: OrgTransaction,
  connectionId: string,
  expiresAt: Date | null,
) {
  await trx
    .updateTable('push_subscriptions')
    .set({ expires_at: expiresAt })
    .where('connection_id', '=', connectionId)
    .execute();
}

export async function deletePushSubscription(trx: OrgTransaction, connectionId: string) {
  await trx.deleteFrom('push_subscriptions').where('connection_id', '=', connectionId).execute();
}

// ---------- pending push changes (U12 BR5.7) ----------

/** BR5.7: the most pending push changes one connection keeps. */
export const MAX_PENDING_PUSH_CHANGES = 1_000;

export interface PendingPushChange {
  type: 'upsert' | 'delete';
  externalId: string;
  scopeId: string | null;
  receivedAt: Date;
}

/**
 * Saves a push's changes, one row per document (the latest winning), then drops the oldest past
 * 1,000 and returns how many it dropped. The connection row is locked first, so two pushes at
 * once cannot both leave more than the cap (NFR design review).
 */
export async function savePushChanges(
  trx: OrgTransaction,
  connectionId: string,
  changes: readonly {
    type: 'upsert' | 'delete';
    externalId: string;
    scopeId?: string | undefined;
  }[],
  now: Date,
): Promise<number> {
  const latest = new Map(changes.map((c) => [c.externalId, c]));
  if (latest.size === 0) return 0;
  await trx
    .selectFrom('connections')
    .select('connection_id')
    .where('connection_id', '=', connectionId)
    .forUpdate()
    .execute();
  await trx
    .insertInto('push_pending_changes')
    .values(
      [...latest.values()].map((c) => ({
        organisation_id: currentOrganisation(),
        connection_id: connectionId,
        external_id: c.externalId,
        change_type: c.type,
        scope_id: c.scopeId ?? null,
        received_at: now,
      })),
    )
    .onConflict((oc) =>
      oc.columns(['connection_id', 'external_id']).doUpdateSet((eb) => ({
        change_type: eb.ref('excluded.change_type'),
        scope_id: eb.ref('excluded.scope_id'),
        received_at: eb.ref('excluded.received_at'),
      })),
    )
    .execute();
  const dropped = await sql`
    DELETE FROM push_pending_changes
     WHERE connection_id = ${connectionId}
       AND external_id IN (
         SELECT external_id FROM push_pending_changes
          WHERE connection_id = ${connectionId}
          ORDER BY received_at DESC, external_id DESC
         OFFSET ${MAX_PENDING_PUSH_CHANGES})
  `.execute(trx);
  return Number(dropped.numAffectedRows ?? 0);
}

/** The rows received at or before `upTo` (the run's claim), oldest first. */
export async function readPushChanges(
  trx: OrgTransaction,
  connectionId: string,
  upTo: Date,
): Promise<PendingPushChange[]> {
  const rows = await trx
    .selectFrom('push_pending_changes')
    .select(['change_type', 'external_id', 'scope_id', 'received_at'])
    .where('connection_id', '=', connectionId)
    .where('received_at', '<=', upTo)
    .orderBy('received_at')
    .orderBy('external_id')
    .limit(MAX_PENDING_PUSH_CHANGES)
    .execute();
  return rows.map((r) => ({
    type: r.change_type,
    externalId: r.external_id,
    scopeId: r.scope_id,
    receivedAt: new Date(r.received_at),
  }));
}

/** Deletes exactly the rows received at or before `upTo`; a row replaced after it stays. */
export async function clearPushChanges(
  trx: OrgTransaction,
  connectionId: string,
  upTo: Date,
): Promise<number> {
  const result = await trx
    .deleteFrom('push_pending_changes')
    .where('connection_id', '=', connectionId)
    .where('received_at', '<=', upTo)
    .executeTakeFirst();
  return Number(result.numDeletedRows);
}

/** NFR4.11 listener guard: one stretch per connection, held until `until`. */
export async function claimListener(
  trx: OrgTransaction,
  connectionId: string,
  now: Date,
  until: Date,
  tokenHash: string,
): Promise<boolean> {
  await trx
    .insertInto('push_subscriptions')
    .values({
      connection_id: connectionId,
      organisation_id: currentOrganisation(),
      token_hash: tokenHash,
    })
    .onConflict((oc) => oc.column('connection_id').doNothing())
    .execute();
  const row = await trx
    .updateTable('push_subscriptions')
    .set({ listener_until: until })
    .where('connection_id', '=', connectionId)
    .where((eb) => eb.or([eb('listener_until', 'is', null), eb('listener_until', '<', now)]))
    .returning('connection_id')
    .executeTakeFirst();
  return row !== undefined;
}

export async function releaseListener(trx: OrgTransaction, connectionId: string) {
  await trx
    .updateTable('push_subscriptions')
    .set({ listener_until: null })
    .where('connection_id', '=', connectionId)
    .execute();
}

export interface VersionRefs {
  sourceDocumentId: string;
  versionNumber: number;
  textRef: string | null;
  rawRef: string | null;
}

const versionRefs = (trx: OrgTransaction) =>
  trx
    .selectFrom('source_document_versions')
    .select([
      'source_document_id as sourceDocumentId',
      'version_number as versionNumber',
      'text_ref as textRef',
      'raw_content_ref as rawRef',
    ]);

/**
 * U9 BR2.2 (reliability design, Holding text): true when no extraction run of the version is
 * still `waiting` or `reading`; the sweeps that delete text keep it until extraction has ended.
 * `table` names the alias of `source_document_versions` in the calling query.
 */
export const notHeldByExtraction = (table = 'source_document_versions') => sql<boolean>`NOT EXISTS (
  SELECT 1 FROM extraction_runs r
   WHERE r.source_document_id = ${sql.ref(`${table}.source_document_id`)}
     AND r.content_hash = ${sql.ref(`${table}.content_hash`)}
     AND r.status IN ('waiting', 'reading'))`;

/** W5 step 4: text whose expiry passed (discard policy); U9: not while extraction holds it. */
export function expiredText(trx: OrgTransaction, now: Date, limit = BATCH): Promise<VersionRefs[]> {
  return versionRefs(trx)
    .where(notHeldByExtraction())
    .where('text_ref', 'is not', null)
    .where('text_expires_at', '<=', now)
    .orderBy('text_expires_at')
    .limit(limit)
    .execute();
}

/** BR6.4: versions stored before `cutoff` that still hold text or raw content (U9: and are not held). */
export function versionsStoredBefore(
  trx: OrgTransaction,
  cutoff: Date,
  limit = BATCH,
): Promise<VersionRefs[]> {
  return versionRefs(trx)
    .where((eb) => eb.or([eb('text_ref', 'is not', null), eb('raw_content_ref', 'is not', null)]))
    .where(notHeldByExtraction())
    .where('stored_at', '<', cutoff)
    .orderBy('stored_at')
    .limit(limit)
    .execute();
}

/** Nulls references whose objects were deleted (references only ever change to null). */
export async function clearRefs(
  trx: OrgTransaction,
  versions: readonly Pick<VersionRefs, 'sourceDocumentId' | 'versionNumber'>[],
  which: { text?: boolean; raw?: boolean },
) {
  if (versions.length === 0 || (!which.text && !which.raw)) return;
  await trx
    .updateTable('source_document_versions')
    .set({
      ...(which.text ? { text_ref: null, text_expires_at: null } : {}),
      ...(which.raw ? { raw_content_ref: null } : {}),
    })
    .where((eb) =>
      eb.or(
        versions.map((v) =>
          eb.and([
            eb('source_document_id', '=', v.sourceDocumentId),
            eb('version_number', '=', v.versionNumber),
          ]),
        ),
      ),
    )
    .execute();
}

// ---------- uploads (W8) ----------

export interface UploadRow {
  sourceDocumentId: string;
  connectionId: string;
  status: string;
  unreadableReason: string | null;
  kind: SourceDocumentKind;
  title: string;
  mediaType: string | null;
  byteSize: number | null;
  uploadedBy: string | null;
  uploadObjectRef: string | null;
  uploadedAt: Date;
}

export function uploadConnectionId(trx: OrgTransaction): Promise<string | undefined> {
  return trx
    .selectFrom('connections')
    .select('connection_id')
    .where('kind_id', '=', 'upload')
    .executeTakeFirst()
    .then((r) => r?.connection_id);
}

/** A source document of the organisation's upload connection, or undefined. */
export async function getUpload(
  trx: OrgTransaction,
  sourceDocumentId: string,
): Promise<UploadRow | undefined> {
  const row = await trx
    .selectFrom('source_documents as d')
    .innerJoin('connections as c', 'c.connection_id', 'd.connection_id')
    .select([
      'd.source_document_id as sourceDocumentId',
      'd.connection_id as connectionId',
      'd.status',
      'd.unreadable_reason as unreadableReason',
      'd.kind',
      'd.title',
      'd.media_type as mediaType',
      'd.byte_size as byteSize',
      'd.uploaded_by as uploadedBy',
      'd.upload_object_ref as uploadObjectRef',
      'd.first_seen_at as uploadedAt',
    ])
    .where('d.source_document_id', '=', sourceDocumentId)
    .where('c.kind_id', '=', 'upload')
    .executeTakeFirst();
  return row && { ...row, byteSize: row.byteSize === null ? null : Number(row.byteSize) };
}

export async function insertUpload(
  trx: OrgTransaction,
  u: {
    sourceDocumentId: string;
    connectionId: string;
    title: string;
    mediaType: string;
    byteSize: number;
    uploadedBy: string;
    objectKey: string;
    at: Date;
  },
) {
  await trx
    .insertInto('source_documents')
    .values({
      source_document_id: u.sourceDocumentId,
      organisation_id: currentOrganisation(),
      connection_id: u.connectionId,
      external_id: u.sourceDocumentId,
      kind: 'document',
      title: u.title,
      source_timestamp: u.at,
      status: 'processing',
      media_type: u.mediaType,
      byte_size: u.byteSize,
      uploaded_by: u.uploadedBy,
      upload_object_ref: u.objectKey,
    })
    .execute();
}

/** BR5.3: unreadable with its reason; the file reference is dropped (the caller deletes it). */
export async function markUnreadable(
  trx: OrgTransaction,
  sourceDocumentId: string,
  reason: UnreadableReason,
) {
  await trx
    .updateTable('source_documents')
    .set({
      status: 'unreadable',
      unreadable_reason: reason,
      upload_object_ref: null,
    })
    .where('source_document_id', '=', sourceDocumentId)
    .where('status', '=', 'processing')
    .execute();
}

export async function clearUploadRef(trx: OrgTransaction, sourceDocumentId: string) {
  await trx
    .updateTable('source_documents')
    .set({ upload_object_ref: null })
    .where('source_document_id', '=', sourceDocumentId)
    .execute();
}

// ---------- metrics (observability design): counts only ----------

/** Connections that are not removed, grouped by kind and health. */
export async function connectionCounts(trx: OrgTransaction, now: Date) {
  const { rows } = await sql<{
    kind: string;
    health: string;
    count: number;
    failed_seconds: number;
    push_active: number;
  }>`
    SELECT kind_id AS kind, health, count(*)::int AS count,
           coalesce(max(extract(epoch FROM ${now}::timestamptz - failed_since)), 0)::float AS failed_seconds,
           count(*) FILTER (WHERE push_active)::int AS push_active
      FROM connections WHERE state <> 'removed'
     GROUP BY kind_id, health
  `.execute(trx);
  return rows.map((r) => ({
    kind: r.kind,
    health: r.health,
    count: r.count,
    failedSeconds: r.failed_seconds,
    pushActive: r.push_active,
  }));
}

/** Stored text and raw bytes (text length, file sizes) and documents held. */
export async function storedTotals(trx: OrgTransaction) {
  const { rows } = await sql<{ bytes: number; documents: number }>`
    SELECT
      coalesce((SELECT sum(text_length) FROM source_document_versions WHERE text_ref IS NOT NULL), 0)
      + coalesce((SELECT sum(d.byte_size) FROM source_documents d
                   WHERE d.upload_object_ref IS NOT NULL
                      OR EXISTS (SELECT 1 FROM source_document_versions v
                                  WHERE v.source_document_id = d.source_document_id
                                    AND v.raw_content_ref IS NOT NULL)), 0) AS bytes,
      (SELECT count(*) FROM source_documents) AS documents
  `.execute(trx);
  return { bytes: Number(rows[0]?.bytes ?? 0), documents: Number(rows[0]?.documents ?? 0) };
}

/**
 * The Admin's connections (W2, W3; BR2.1 to BR2.8, BR4.4; security design, Credentials and Never
 * out). Credentials are tested before anything is stored, sealed with the binding
 * `connection:<id>`, and never answered: views are an explicit field list. Every change is written
 * to U2's admin activity log in the same transaction (BR2.8).
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { z } from 'zod';
import { openKey, sealedFromJson, sealedToJson, sealKey } from '@ce/db/ai-key-seal';
import type { ScopeSelection, SealedJson } from '@ce/db/schema';
import { ConnectorError, type Connector, type Credentials } from '@ce/connectors/contract';
import type { Principal } from '../access/principal.ts';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { DETAILS, ProblemError } from '../domain/errors.ts';
import { insertActivity } from '../settings/index.ts';
import { runCall } from './connector-fetch.ts';
import type { IngestionCore } from './core.ts';
import { safeMessage } from './log.ts';
import { REMOVE_CONTENT, type PushService } from './push-service.ts';
import * as repo from './repo.ts';
import type { SyncService } from './sync-service.ts';

const credentials = z.record(z.string().min(1).max(100), z.string().max(10_000));

export const createConnectionBody = z
  .object({
    kindId: z.string().min(1).max(40),
    displayName: z.string().trim().min(1).max(80),
    credentials,
  })
  .strict();

export const patchConnectionBody = z
  .object({
    displayName: z.string().trim().min(1).max(80).optional(),
    scopes: z.array(z.string().min(1).max(400)).max(500).optional(),
    credentials: credentials.optional(),
    state: z.enum(['active', 'disabled']).optional(),
  })
  .strict();

const conflict = () => new ProblemError('connection-conflict');

/** The answer for one connection: an explicit field list, never a credential (NFR5.5). */
function view(c: repo.ConnectionView) {
  return {
    connectionId: c.connectionId,
    kindId: c.kindId,
    displayName: c.displayName,
    scopes: c.scopes,
    state: c.state,
    health: c.health,
    failureKind: c.failureKind,
    lastError: c.lastError,
    lastSyncAt: c.lastSyncAt?.toISOString() ?? null,
    failingOverAnHour: c.failingOverAnHour,
    providerUnavailable: c.providerUnavailable,
    pushActive: c.pushActive,
    builtIn: c.builtIn,
    credentialFieldsSet: c.credentialFieldsSet,
    createdAt: c.createdAt.toISOString(),
  };
}

/** A connector error as the 422 an Admin reads: the C4 code and a content-free message. */
function refusedBy(error: unknown): ProblemError {
  const code =
    error instanceof ConnectorError
      ? error.code
      : (error as { code?: string })?.code === 'timeout'
        ? 'timeout'
        : 'connector-error';
  const message = error instanceof ConnectorError ? safeMessage(error.code, error.message) : code;
  return new ProblemError('validation-failed', [{ field: 'credentials', message, code }]);
}

export function createConnectionsService(
  c: IngestionCore,
  deps: { push: Pick<PushService, 'requestPushSetupIn'>; sync: Pick<SyncService, 'requestSyncIn'> },
) {
  const admin = (p: Principal) => {
    if (p.role !== 'Admin') throw new ProblemError('forbidden');
  };
  const call = <T>(
    op: Parameters<typeof runCall>[0]['call'],
    fn: Parameters<typeof runCall<T>>[1],
  ) =>
    runCall<T>(
      { installMode: c.installMode, call: op, ...(c.resolve ? { resolve: c.resolve } : {}) },
      fn,
    );

  /** The kind's connector, when it is available and not built in. */
  function connectorFor(kindId: string): Connector {
    const connector = c.connector(kindId);
    if (!connector)
      throw new ProblemError('validation-failed', [
        { field: 'kindId', message: 'No available kind of connection has this id.' },
      ]);
    return connector;
  }

  /** BR2.1: exactly the kind's credential fields, each set. */
  function checkFields(connector: Connector, given: Credentials) {
    const wanted = connector.manifest.credentialFields.map((f) => f.name);
    const names = Object.keys(given);
    const missing = wanted.filter((n) => !given[n]);
    const unknown = names.filter((n) => !wanted.includes(n));
    if (missing.length > 0 || unknown.length > 0)
      throw new ProblemError(
        'validation-failed',
        [...missing, ...unknown].map((n) => ({
          field: `credentials.${n}`,
          message: missing.includes(n) ? 'Required.' : 'Not a field of this kind.',
        })),
      );
  }

  const seal = (organisationId: string, connectionId: string, creds: Credentials): SealedJson =>
    sealedToJson(
      sealKey(c.keyring, JSON.stringify(creds), {
        organisationId,
        credentialId: `connection:${connectionId}`,
      }),
    );

  function open(organisationId: string, conn: repo.ConnectionRow): Credentials {
    if (!conn.sealedCredentials) throw conflict();
    const opened = openKey(c.keyring, sealedFromJson(conn.sealedCredentials), {
      organisationId,
      credentialId: `connection:${conn.connectionId}`,
    });
    if (!opened.ok) throw new ProblemError('internal');
    return JSON.parse(opened.key) as Credentials;
  }

  async function test(connector: Connector, creds: Credentials) {
    try {
      return await call('testConnection', (ctx) => connector.testConnection(creds, ctx));
    } catch (error) {
      throw refusedBy(error);
    }
  }

  async function describe(connector: Connector, creds: Credentials) {
    try {
      return await call('describeScopes', (ctx) => connector.describeScopes(creds, ctx));
    } catch (error) {
      throw refusedBy(error);
    }
  }

  async function viewOf(trx: OrgTransaction, connectionId: string) {
    const v = (await repo.listConnections(trx, c.now())).find(
      (x) => x.connectionId === connectionId,
    );
    if (!v) throw new ProblemError('not-found');
    return view(v);
  }

  /** BR2.3: one live connection per provider account across the install. */
  async function accountTaken(trx: OrgTransaction, kindId: string, account: string) {
    const { rows } = await sql<{ taken: boolean }>`
      SELECT ingestion_account_taken(${kindId}, ${account}) AS taken
    `.execute(trx);
    return rows[0]?.taken === true;
  }

  const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === '23505';

  async function live(trx: OrgTransaction, connectionId: string) {
    const conn = await repo.getConnection(trx, connectionId);
    if (!conn) throw new ProblemError('not-found');
    return conn;
  }

  return {
    /** `GET /connector-kinds`: what an Admin can add. */
    async kinds(principal: Principal) {
      admin(principal);
      const kinds = await c.inOrg(principal.organisationId, (trx) =>
        trx
          .selectFrom('connector_kinds')
          .select([
            'kind_id as kindId',
            'display_name as displayName',
            'scope_kinds as scopeKinds',
            'credential_fields as credentialFields',
            'push_mode as pushMode',
          ])
          .where('status', '=', 'available')
          .where('built_in', '=', false)
          .orderBy('kind_id')
          .execute(),
      );
      return { connectorKinds: kinds.filter((k) => c.connector(k.kindId)) };
    },

    /** `GET /connections` (BR4.4, AC1.9.3): health per connection and the banner's names. */
    async list(principal: Principal) {
      admin(principal);
      const all = await c.inOrg(principal.organisationId, (trx) =>
        repo.listConnections(trx, c.now()),
      );
      return {
        connections: all.map(view),
        banner: all.filter((x) => x.failingOverAnHour).map((x) => x.displayName),
      };
    },

    /** W2: test, then store sealed; answers the connection and its scope options. */
    async create(principal: Principal, body: z.infer<typeof createConnectionBody>) {
      admin(principal);
      const org = principal.organisationId;
      const connector = connectorFor(body.kindId);
      checkFields(connector, body.credentials);
      const { externalAccountId } = await test(connector, body.credentials);
      const connectionId = randomUUID();
      const created = await c
        .inOrg(org, async (trx) => {
          // U13 BR6.2: an export-only connection has no account to be taken.
          if (
            externalAccountId !== null &&
            (await accountTaken(trx, body.kindId, externalAccountId))
          )
            throw conflict();
          await repo.insertConnection(trx, {
            connectionId,
            kindId: body.kindId,
            displayName: body.displayName,
            externalAccountId,
            sealedCredentials: seal(org, connectionId, body.credentials),
            createdBy: principal.id,
          });
          await insertActivity(trx, {
            actorId: principal.id,
            action: 'connection-create',
            subjectRef: `connection:${connectionId}`,
            changedFields: { kindId: body.kindId },
          });
          return viewOf(trx, connectionId);
        })
        .catch((error: unknown) => {
          if (isUniqueViolation(error)) throw conflict();
          throw error;
        });
      const scopeOptions = await describe(connector, body.credentials).catch(() => []);
      return { connection: created, scopeOptions };
    },

    /** `GET /connections/{id}/scope-options`. */
    async scopeOptions(principal: Principal, connectionId: string) {
      admin(principal);
      const org = principal.organisationId;
      const conn = await c.inOrg(org, (trx) => live(trx, connectionId));
      if (conn.builtIn || conn.state === 'removed') throw conflict();
      return { scopeOptions: await describe(connectorFor(conn.kindId), open(org, conn)) };
    },

    /** W3 and the Admin's other changes: name, credentials, scopes, enable or disable. */
    async patch(
      principal: Principal,
      connectionId: string,
      body: z.infer<typeof patchConnectionBody>,
    ) {
      admin(principal);
      const org = principal.organisationId;
      const conn = await c.inOrg(org, (trx) => live(trx, connectionId));
      if (conn.state === 'removed') throw conflict();
      if (conn.builtIn && (body.state || body.scopes || body.credentials)) throw conflict();
      const connector = conn.builtIn ? undefined : connectorFor(conn.kindId);
      let creds: Credentials | undefined;
      // U13 BR6.2: null for an export-only account (no uniqueness check; it reads nothing).
      let account: string | null | undefined;
      if (body.credentials && connector) {
        checkFields(connector, body.credentials);
        creds = body.credentials;
        account = (await test(connector, creds)).externalAccountId;
      }
      let scopes: ScopeSelection[] | undefined;
      if (body.scopes && connector) {
        const offered = new Map(
          (await describe(connector, creds ?? open(org, conn))).map((s) => [s.scopeId, s]),
        );
        const outside = body.scopes.filter((id) => !offered.has(id));
        if (outside.length > 0)
          throw new ProblemError('validation-failed', [
            { field: 'scopes', message: 'Some scopes are not offered by this connection.' },
          ]);
        scopes = [...new Set(body.scopes)].map((id) => {
          const s = offered.get(id) as ScopeSelection;
          return { scopeId: s.scopeId, kind: s.kind, label: s.label };
        });
      }
      return c.inOrg(org, async (trx) => {
        const before = await live(trx, connectionId);
        if (account && account !== before.externalAccountId) {
          if (await accountTaken(trx, before.kindId, account)) throw conflict();
        }
        const added =
          scopes?.some((s) => !before.scopes.some((b) => b.scopeId === s.scopeId)) ?? false;
        await repo.updateConnection(trx, connectionId, {
          ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
          ...(creds ? { sealedCredentials: seal(org, connectionId, creds) } : {}),
          ...(account !== undefined ? { externalAccountId: account } : {}),
          ...(scopes ? { scopes } : {}),
          // BR2.5: a new scope is listed in full.
          ...(added ? { cursor: null } : {}),
          ...(body.state ? { state: body.state } : {}),
          ...(body.state === 'disabled' ? { pushActive: false } : {}),
        });
        const state = body.state ?? before.state;
        const hasScopes = (scopes ?? before.scopes).length > 0;
        if (state === 'active' && hasScopes && (scopes || body.state === 'active' || creds)) {
          if (!before.pushActive) await deps.push.requestPushSetupIn(trx, connectionId);
          await deps.sync.requestSyncIn(
            trx,
            connectionId,
            scopes && before.scopes.length === 0 ? 'first-run' : 'sync-now',
          );
        }
        if (body.state === 'disabled' && before.state === 'active')
          await deps.push.requestPushSetupIn(trx, connectionId, true);
        await insertActivity(trx, {
          actorId: principal.id,
          action: 'connection-change',
          subjectRef: `connection:${connectionId}`,
          changedFields: { fields: Object.keys(body).sort() },
        });
        return viewOf(trx, connectionId);
      });
    },

    /** BR2.7: removed is final; the content-removal job unsubscribes, then deletes. */
    async remove(principal: Principal, connectionId: string) {
      admin(principal);
      await c.inOrg(principal.organisationId, async (trx) => {
        const conn = await live(trx, connectionId);
        if (conn.builtIn || conn.state === 'removed') throw conflict();
        await repo.markRemoved(trx, connectionId);
        await c.queue.enqueue(trx, REMOVE_CONTENT, { connectionId });
        await insertActivity(trx, {
          actorId: principal.id,
          action: 'connection-remove',
          subjectRef: `connection:${connectionId}`,
        });
      });
    },

    /** `POST /connections/{id}/sync` (Sync now). */
    async syncNow(principal: Principal, connectionId: string) {
      admin(principal);
      return c.inOrg(principal.organisationId, async (trx) => {
        const conn = await live(trx, connectionId);
        if (conn.builtIn || conn.state !== 'active') throw conflict();
        // U13 BR6.5: an export-only connection has nothing to sync.
        if (conn.externalAccountId === null && c.connector(conn.kindId)?.manifest.exportImport)
          throw new ProblemError('connection-conflict', [], DETAILS.exportsOnly);
        return { queued: await deps.sync.requestSyncIn(trx, connectionId, 'sync-now') };
      });
    },
  };
}

export type ConnectionsService = ReturnType<typeof createConnectionsService>;

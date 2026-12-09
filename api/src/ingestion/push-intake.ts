/**
 * `POST /v1/connector-push/{pushToken}` (W7; BR3.3; security design, Push intake; NFR5.6).
 * Order: the per-address limit; the token's hash looked up; an unknown, disabled or removed
 * connection, or a suspended organisation, gets the same 202 as a good push with nothing written
 * for the token; then the per-token limit; then the connector checks the call with the opened
 * push secret. A good push asks for one sync (the run guard folds repeats) and stamps
 * `last_push_at`. The body and the token are never logged; each outcome is counted by kind and
 * reason (observability design), `unknown` standing for a kind not yet known.
 */
import { sql } from 'kysely';
import { openKey, sealedFromJson } from '@ce/db/ai-key-seal';
import { checkPushChanges } from '@ce/connectors/check';
import type { PushVerification } from '@ce/connectors/contract';
import { hitLimit, LIMITS } from '../access/rate-limits.ts';
import { ProblemError } from '../domain/errors.ts';
import type { IngestionCore } from './core.ts';
import * as repo from './repo.ts';
import { tokenHash } from './push-service.ts';
import type { SyncService } from './sync-service.ts';

export type PushOutcome =
  | { kind: 'accepted' }
  | { kind: 'challenge'; response: NonNullable<PushVerification['challengeResponse']> };

type Reason = 'rate-limited' | 'unknown-token' | 'inactive' | 'bad-signature' | 'pending';

const ACCEPTED: PushOutcome = { kind: 'accepted' };

export function createPushIntake(c: IngestionCore, sync: Pick<SyncService, 'queueSyncIn'>) {
  const reject = (kind: string, reason: Reason, connectionId?: string) => {
    c.metrics.pushRejected.inc({ kind, reason });
    c.log('push.rejected', { kindId: kind, reason, ...(connectionId ? { connectionId } : {}) });
  };
  const limited = (kind: string, retryAfterSeconds: number) => {
    reject(kind, 'rate-limited');
    const e = new ProblemError('rate-limited');
    e.retryAfter = retryAfterSeconds;
    return e;
  };

  return async function intake(input: {
    pushToken: string;
    ip: string;
    headers: Record<string, string>;
    query: Record<string, string>;
    body: Uint8Array;
  }): Promise<PushOutcome> {
    const started = performance.now();
    const byIp = await hitLimit(c.db, LIMITS.connectorPushIp, input.ip, c.now());
    if (!byIp.allowed) throw limited('unknown', byIp.retryAfterSeconds);

    const hash = tokenHash(input.pushToken);
    const { rows } = await sql<{
      organisation_id: string;
      connection_id: string;
      kind_id: string;
      pending: boolean;
    }>`
      SELECT organisation_id, connection_id, kind_id, pending FROM ingestion_push_target(${hash})
    `.execute(c.db);
    const target = rows[0];
    const connector = target && c.connector(target.kind_id);
    if (!target || !connector?.verifyPush) {
      reject('unknown', 'unknown-token');
      return ACCEPTED;
    }
    const kind = target.kind_id;
    const connectionId = target.connection_id;
    // U12 NFR5.6: a hand-set-up kind sends all its events to one token, so it gets the higher limit.
    const tokenRule =
      connector.manifest.pushSetup === 'manual'
        ? LIMITS.connectorPushTokenManual
        : LIMITS.connectorPushToken;

    // U11 NFR5.24: a token handed out but not yet reported back only answers the provider's
    // handshake (no secret exists yet); anything else to it is accepted and dropped.
    if (target.pending) {
      const byToken = await hitLimit(c.db, tokenRule, hash, c.now());
      if (!byToken.allowed) throw limited(kind, byToken.retryAfterSeconds);
      const verdict = await connector.verifyPush({
        headers: input.headers,
        query: input.query,
        body: input.body,
        secret: '',
      });
      if (verdict.valid && verdict.challengeResponse)
        return { kind: 'challenge', response: verdict.challengeResponse };
      reject(kind, 'pending', connectionId);
      return ACCEPTED;
    }

    const org = target.organisation_id;
    const live = await c.inOrg(org, async (trx) => {
      const o = await trx
        .selectFrom('organisations')
        .select('status')
        .where('organisation_id', '=', org)
        .executeTakeFirst();
      if (o?.status !== 'active') return undefined;
      return trx
        .selectFrom('connections as c')
        .innerJoin('push_subscriptions as p', 'p.connection_id', 'c.connection_id')
        .select(['c.state', 'c.scopes', 'p.sealed_secret as sealedSecret'])
        .where('c.connection_id', '=', connectionId)
        .executeTakeFirst();
    });
    if (!live || live.state !== 'active' || !live.sealedSecret) {
      reject(kind, 'inactive', connectionId);
      return ACCEPTED;
    }

    const byToken = await hitLimit(c.db, tokenRule, hash, c.now());
    if (!byToken.allowed) throw limited(kind, byToken.retryAfterSeconds);

    const opened = openKey(c.keyring, sealedFromJson(live.sealedSecret), {
      organisationId: org,
      credentialId: `push:${connectionId}`,
    });
    if (!opened.ok) throw new ProblemError('internal');
    const verdict = await connector.verifyPush({
      headers: input.headers,
      query: input.query,
      body: input.body,
      secret: opened.key,
    });
    if (!verdict.valid) {
      reject(kind, 'bad-signature', connectionId);
      throw new ProblemError('unauthenticated');
    }

    // U12 BR5.7, NFR5.31: only well-formed changes in chosen scopes are kept; a connector that
    // breaks the contract has its changes dropped, and the sync's listing still catches up.
    const checked = checkPushChanges(verdict.changes);
    const chosen = new Set(live.scopes.map((s) => s.scopeId));
    const changes = checked.ok
      ? checked.changes.filter((ch) => ch.scopeId !== undefined && chosen.has(ch.scopeId))
      : [];

    const jobId = await c.inOrg(org, async (trx) => {
      await trx
        .updateTable('push_subscriptions')
        .set({ last_push_at: c.now() })
        .where('connection_id', '=', connectionId)
        .execute();
      if (changes.length > 0) {
        const dropped = await repo.savePushChanges(trx, connectionId, changes, c.now());
        if (dropped > 0) c.metrics.pushChangesDropped.inc({ kind }, dropped);
      }
      return sync.queueSyncIn(trx, connectionId, 'push');
    });
    c.metrics.pushReceived.inc({ kind });
    c.metrics.pushToJob.observe({ kind }, (performance.now() - started) / 1000);
    c.log('push.accepted', {
      organisationId: org,
      connectionId,
      kindId: kind,
      ...(jobId ? { jobId } : {}),
      // The refused changes are logged as a code and a count only, never their ids.
      ...(checked.ok ? {} : { code: 'changes-refused', count: checked.count }),
    });
    return verdict.challengeResponse
      ? { kind: 'challenge', response: verdict.challengeResponse }
      : ACCEPTED;
  };
}

export type PushIntake = ReturnType<typeof createPushIntake>;

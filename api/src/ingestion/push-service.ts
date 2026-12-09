/**
 * Push setup and listeners, api side (W6; BR3.2; scalability design NFR4.8, NFR4.11; reliability
 * design NFR10.5). api decides what the worker does for `connection.push-setup` and records what
 * it did; the worker only calls the connector. Push trouble never touches a connection's health:
 * on any failure push is off and the 2- or 15-minute check carries on.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { ProblemError } from '../domain/errors.ts';
import type { IngestionCore } from './core.ts';
import * as repo from './repo.ts';
import type { ListenerAnswer, PushRecordBody, PushSetupAnswer } from './wire.ts';

export const PUSH_SETUP = 'connection.push-setup';
export const CONNECTION_LISTEN = 'connection.listen';
export const REMOVE_CONTENT = 'source.remove-content';
/** NFR4.11: a stretch holds its connection a little longer than the 9 minutes it runs. */
export const LISTENER_HOLD_MS = 10 * 60_000;
/** BR3.2: a subscription this close to expiry is renewed. */
export const RENEW_WITHIN_MS = 86_400_000;

export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

/** BR3.2: a webhook needs a public address; `*.localhost` cannot be reached by a provider. */
export function publicCallbackBase(base: string | null): string | null {
  if (!base) return null;
  try {
    const host = new URL(base).hostname;
    if (host === 'localhost' || host.endsWith('.localhost')) return null;
    return base.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function createPushService(c: IngestionCore) {
  const webhookBase = publicCallbackBase(c.callbackBase);

  /** Flips `push_setup_pending` once and queues the job (the scheduler, scope changes, removal). */
  async function requestPushSetupIn(trx: OrgTransaction, connectionId: string, remove = false) {
    if (!(await repo.requestPushSetup(trx, connectionId, c.now()))) return false;
    await c.queue.enqueue(trx, PUSH_SETUP, { connectionId, ...(remove ? { remove: true } : {}) });
    return true;
  }

  async function connectionOf(trx: OrgTransaction, connectionId: string) {
    const conn = await repo.getConnection(trx, connectionId);
    if (!conn) throw new ProblemError('not-found');
    return conn;
  }

  return {
    webhooks: webhookBase !== null,
    requestPushSetupIn,

    /** W6 step 1 and 2, and removal: what the worker should do now. */
    plan(organisationId: string, connectionId: string, remove: boolean): Promise<PushSetupAnswer> {
      return c.inOrg<PushSetupAnswer>(organisationId, async (trx) => {
        const conn = await repo.getConnection(trx, connectionId);
        if (!conn) return { action: 'skip', reason: 'removed' };
        const sub = await repo.getPushSubscription(trx, connectionId);
        const creds = conn.sealedCredentials;
        if (remove || conn.state !== 'active') {
          if (!sub?.subscriptionId && conn.state !== 'removed') {
            await repo.deletePushSubscription(trx, connectionId);
            await repo.setPushState(trx, connectionId, { pushActive: false });
            return { action: 'skip', reason: 'nothing-to-remove' };
          }
          return {
            action: 'unsubscribe',
            kindId: conn.kindId,
            sealedCredentials: creds,
            subscriptionId: sub?.subscriptionId ?? null,
          };
        }
        const off = async (reason: string) => {
          await repo.setPushState(trx, connectionId, { pushActive: false });
          return { action: 'skip' as const, reason };
        };
        if (conn.builtIn || conn.pushMode === 'none') return off('no-push');
        if (conn.pushMode === 'listen') {
          // NFR4.11: the listener runs as its own job; its guard refuses a second stretch.
          await repo.setPushState(trx, connectionId, {});
          await c.queue.enqueue(trx, CONNECTION_LISTEN, { connectionId });
          return { action: 'skip', reason: 'listener-queued' };
        }
        if (!webhookBase) return off('no-public-address');
        const now = c.now().getTime();
        // Security design: 32 random bytes; only the hash is stored, when the worker reports back.
        const pushToken = randomBytes(32).toString('base64url');
        const callbackUrl = `${webhookBase}/v1/connector-push/${pushToken}`;
        // U11 NFR5.24: the provider may check the new address before the worker reports back.
        const pending = () =>
          repo.setPendingPushToken(trx, connectionId, tokenHash(pushToken), c.now());
        if (sub?.subscriptionId) {
          if (sub.expiresAt && sub.expiresAt.getTime() - now <= RENEW_WITHIN_MS) {
            await pending();
            return {
              action: 'renew',
              kindId: conn.kindId,
              sealedCredentials: creds,
              subscriptionId: sub.subscriptionId,
              scopes: conn.scopes,
              callbackUrl,
              pushToken,
            };
          }
          await repo.setPushState(trx, connectionId, { pushActive: true });
          return { action: 'skip', reason: 'current' };
        }
        await pending();
        return {
          action: 'subscribe',
          kindId: conn.kindId,
          scopes: conn.scopes,
          sealedCredentials: creds,
          callbackUrl,
          pushToken,
        };
      });
    },

    /** `PUT /internal/ingestion/connections/{id}/push`: what the worker did. */
    record(organisationId: string, connectionId: string, body: PushRecordBody) {
      return c.inOrg(organisationId, async (trx) => {
        const conn = await connectionOf(trx, connectionId);
        switch (body.status) {
          case 'subscribed':
            await repo.upsertPushSubscription(trx, connectionId, {
              tokenHash: tokenHash(body.pushToken),
              subscriptionId: body.subscriptionId,
              expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
              sealedSecret: body.sealedSecret,
            });
            await repo.setPushState(trx, connectionId, { pushActive: conn.state === 'active' });
            break;
          case 'renewed':
            await repo.setSubscriptionExpiry(
              trx,
              connectionId,
              body.expiresAt ? new Date(body.expiresAt) : null,
            );
            if (body.pushToken)
              await repo.clearPendingPushToken(trx, connectionId, tokenHash(body.pushToken));
            await repo.setPushState(trx, connectionId, { pushActive: conn.state === 'active' });
            break;
          case 'failed':
            // U11: the token handed out for this attempt is dropped; an active one stays.
            if (body.pushToken)
              await repo.clearPendingPushToken(trx, connectionId, tokenHash(body.pushToken));
            // NFR10.5: push off, health untouched; the scheduler asks again within the hour rule.
            await repo.releaseListener(trx, connectionId);
            await repo.setPushState(trx, connectionId, { pushActive: false });
            break;
          case 'removed': {
            await repo.deletePushSubscription(trx, connectionId);
            const removed = conn.state === 'removed';
            // BR2.7 removal order: credentials go only once push is unsubscribed with them.
            await repo.setPushState(trx, connectionId, {
              pushActive: false,
              credentialsGone: removed,
            });
            if (removed) await c.queue.enqueue(trx, REMOVE_CONTENT, { connectionId });
            break;
          }
        }
        return {};
      });
    },

    /** NFR4.11: grants one listener stretch, or `busy` while another holds the connection. */
    startListener(organisationId: string, connectionId: string): Promise<ListenerAnswer> {
      return c.inOrg<ListenerAnswer>(organisationId, async (trx) => {
        const conn = await repo.getConnection(trx, connectionId);
        if (!conn || conn.state !== 'active') return { action: 'skip', reason: 'not-active' };
        if (conn.pushMode !== 'listen') return { action: 'skip', reason: 'not-listen' };
        const now = c.now();
        // A listener has no push address: its row's token hash is random and never published.
        const claimed = await repo.claimListener(
          trx,
          connectionId,
          now,
          new Date(now.getTime() + LISTENER_HOLD_MS),
          tokenHash(randomBytes(32).toString('base64url')),
        );
        if (!claimed) return { action: 'busy' };
        await repo.setPushState(trx, connectionId, { pushActive: true });
        return {
          action: 'run',
          kindId: conn.kindId,
          scopes: conn.scopes,
          sealedCredentials: conn.sealedCredentials,
        };
      });
    },

    /** The stretch ended on time: release the guard and queue the next stretch. */
    endListener(organisationId: string, connectionId: string) {
      return c.inOrg(organisationId, async (trx) => {
        await repo.releaseListener(trx, connectionId);
        const conn = await repo.getConnection(trx, connectionId);
        if (conn?.state === 'active' && conn.pushMode === 'listen')
          await c.queue.enqueue(trx, CONNECTION_LISTEN, { connectionId });
        return {};
      });
    },
  };
}

export type PushService = ReturnType<typeof createPushService>;

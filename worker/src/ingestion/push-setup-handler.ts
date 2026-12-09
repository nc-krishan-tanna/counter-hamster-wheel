/**
 * `connection.push-setup` (W6; BR3.2; reliability design NFR10.5): asks api what to do, then
 * subscribes, renews or unsubscribes through the connector, seals the signing secret with the
 * binding `push:<connectionId>`, and reports back through `PUT .../push`. A webhook needs api's
 * public address (api answers `skip` without one). Push trouble is never a connection failure:
 * the job reports `failed`, push stays off and the regular checks carry on. With `remove`, it
 * unsubscribes while the credentials still exist and then reports `removed` (BR2.7 order).
 * U10 BR5.7: a `renew` refused with `not-supported` unsubscribes the old subscription and
 * subscribes afresh with the new push token api handed out with the renewal.
 */
import { sealKey, sealedToJson, type Keyring } from '@ce/db/ai-key-seal';
import { ConnectorError, type Connector } from '@ce/connectors/contract';
import type { InstallMode, Resolver } from '@ce/api/ai-gateway/index';
import { runCall } from '@ce/api/ingestion/connector-fetch';
import { createIngestionLog } from '@ce/api/ingestion/log';
import {
  pushSetupJobPayload,
  type PushRecordBody,
  type PushSetupAnswer,
} from '@ce/api/ingestion/wire';
import type { Job } from '@ce/api/jobs/job-queue';
import type { IngestionApiClient } from './api-client.ts';
import { classify } from './sync-handler.ts';
import { openCredentials } from './credentials.ts';

export interface PushSetupDeps {
  api: IngestionApiClient;
  keyring: Keyring;
  connectors: readonly Connector[];
  installMode: InstallMode;
  resolve?: Resolver;
  log?: (line: Record<string, unknown>) => void;
}

const invalidPayload = () =>
  Object.assign(new Error('connection.push-setup needs { connectionId, remove? }'), {
    code: 'invalid-payload',
    retryable: false,
  });

export function createPushSetupHandler(d: PushSetupDeps) {
  const byKind = new Map(d.connectors.map((c) => [c.manifest.kindId, c]));
  const log = createIngestionLog(d.log ?? ((line) => console.log(JSON.stringify(line))));
  const opts = (call: 'subscribe' | 'renew' | 'unsubscribe') => ({
    installMode: d.installMode,
    call,
    ...(d.resolve ? { resolve: d.resolve } : {}),
  });

  return async function handlePushSetup(job: Job): Promise<void> {
    const parsed = pushSetupJobPayload.safeParse(job.payload);
    if (!parsed.success) throw invalidPayload();
    const { connectionId, remove = false } = parsed.data;
    const org = job.organisationId;
    const path = `/internal/ingestion/connections/${connectionId}`;
    const report = (body: PushRecordBody) => d.api.call(org, 'PUT', `${path}/push`, body);

    const plan = await d.api.call<PushSetupAnswer>(org, 'POST', `${path}/push-setup`, { remove });
    if (plan.action === 'skip') return;
    const connector = byKind.get(plan.kindId);
    const credentials = openCredentials(d.keyring, plan.sealedCredentials, org, connectionId);

    if (plan.action === 'unsubscribe') {
      const unsubscribe = connector?.unsubscribe?.bind(connector);
      const subscriptionId = plan.subscriptionId;
      if (unsubscribe && credentials && subscriptionId) {
        // A refused unsubscribe must not keep the credentials: the provider's own expiry ends it.
        await runCall(opts('unsubscribe'), (ctx) =>
          unsubscribe({ credentials, subscriptionId }, ctx),
        ).catch((error: unknown) =>
          log('job.failed', { organisationId: org, connectionId, code: classify(error).code }),
        );
      }
      await report({ status: 'removed' });
      return;
    }

    try {
      const renew = connector?.renew?.bind(connector);
      const subscribe = connector?.subscribe?.bind(connector);
      if (!renew || !subscribe || !credentials) throw new Error('unavailable');
      if (plan.action === 'renew') {
        const renewed = await runCall(opts('renew'), (ctx) =>
          renew({ credentials, subscriptionId: plan.subscriptionId }, ctx),
        ).catch((error: unknown) => {
          // U10 BR5.7: not-supported means "subscribe afresh"; anything else is a failure.
          if (error instanceof ConnectorError && error.code === 'not-supported') return null;
          throw error;
        });
        if (renewed) {
          await report({
            status: 'renewed',
            expiresAt: renewed.expiresAt,
            pushToken: plan.pushToken,
          });
          return;
        }
        const unsubscribe = connector?.unsubscribe?.bind(connector);
        if (unsubscribe)
          await runCall(opts('unsubscribe'), (ctx) =>
            unsubscribe({ credentials, subscriptionId: plan.subscriptionId }, ctx),
          ).catch((error: unknown) =>
            log('job.failed', {
              organisationId: org,
              connectionId,
              operation: 'unsubscribe',
              code: classify(error).code,
            }),
          );
      }
      const subscribed = await runCall(opts('subscribe'), (ctx) =>
        subscribe(
          {
            credentials,
            scopes: plan.scopes as Parameters<Connector['listChanges']>[0]['scopes'],
            callbackUrl: plan.callbackUrl,
          },
          ctx,
        ),
      );
      const sealedSecret = sealedToJson(
        sealKey(d.keyring, subscribed.secret, {
          organisationId: org,
          credentialId: `push:${connectionId}`,
        }),
      );
      await report({
        status: 'subscribed',
        pushToken: plan.pushToken,
        subscriptionId: subscribed.subscriptionId,
        expiresAt: subscribed.expiresAt,
        sealedSecret,
      });
    } catch (error) {
      const code = classify(error).code;
      log('job.failed', { organisationId: org, connectionId, operation: plan.action, code });
      // U11 NFR5.24: api drops the pending token handed out for this attempt.
      await report({ status: 'failed', code, pushToken: plan.pushToken });
    }
  };
}

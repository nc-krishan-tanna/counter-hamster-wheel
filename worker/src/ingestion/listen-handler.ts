/**
 * `connection.listen` (W6 step 2; scalability design NFR4.11): runs a listen kind's `listen` for
 * one bounded stretch (9 minutes), after api grants it through the listener guard; a second job
 * for the same connection gets `busy` and completes. Each `onChange` asks api for a `push` sync,
 * so the run guard merges a burst into one job. A stretch that ends on time asks api for the next
 * one; one that fails or ends early turns push off, and the scheduler's push-setup check restarts
 * it later. Never a connection failure (NFR10.5).
 */
import type { Keyring } from '@ce/db/ai-key-seal';
import type { Connector } from '@ce/connectors/contract';
import type { InstallMode, Resolver } from '@ce/api/ai-gateway/index';
import { CALL_TIMEOUT_MS, runCall } from '@ce/api/ingestion/connector-fetch';
import { createIngestionLog } from '@ce/api/ingestion/log';
import { listenJobPayload, type ListenerAnswer } from '@ce/api/ingestion/wire';
import type { Job } from '@ce/api/jobs/job-queue';
import type { IngestionApiClient } from './api-client.ts';
import { openCredentials } from './credentials.ts';
import { classify } from './sync-handler.ts';

export interface ListenDeps {
  api: IngestionApiClient;
  keyring: Keyring;
  connectors: readonly Connector[];
  installMode: InstallMode;
  /** The stretch length; 9 minutes unless a test shortens it. */
  stretchMs?: number;
  resolve?: Resolver;
  log?: (line: Record<string, unknown>) => void;
}

export function createListenHandler(d: ListenDeps) {
  const byKind = new Map(d.connectors.map((c) => [c.manifest.kindId, c]));
  const log = createIngestionLog(d.log ?? ((line) => console.log(JSON.stringify(line))));
  const stretchMs = d.stretchMs ?? CALL_TIMEOUT_MS.listen;

  return async function handleListen(job: Job): Promise<void> {
    const parsed = listenJobPayload.safeParse(job.payload);
    if (!parsed.success)
      throw Object.assign(new Error('connection.listen needs { connectionId }'), {
        code: 'invalid-payload',
        retryable: false,
      });
    const { connectionId } = parsed.data;
    const org = job.organisationId;
    const path = `/internal/ingestion/connections/${connectionId}`;

    const grant = await d.api.call<ListenerAnswer>(org, 'POST', `${path}/listener`);
    if (grant.action !== 'run') return;

    const connector = byKind.get(grant.kindId);
    const credentials = openCredentials(d.keyring, grant.sealedCredentials, org, connectionId);
    const requests: Promise<unknown>[] = [];
    const onChange = () => {
      requests.push(
        d.api
          .call(org, 'POST', `${path}/sync-requests`, { trigger: 'push' })
          .catch(() =>
            log('job.failed', { organisationId: org, connectionId, code: 'sync-request-failed' }),
          ),
      );
    };
    const started = performance.now();
    let onTime = false;
    try {
      if (!connector?.listen || !credentials) throw new Error('unavailable');
      const listen = connector.listen.bind(connector);
      const scopes = grant.scopes as Parameters<Connector['listChanges']>[0]['scopes'];
      await runCall(
        {
          installMode: d.installMode,
          call: 'listen',
          timeoutMs: stretchMs,
          ...(d.resolve ? { resolve: d.resolve } : {}),
        },
        (ctx) => listen({ credentials, scopes, onChange }, ctx),
      ).catch((error: unknown) => {
        if (classify(error).code !== 'timeout') throw error;
      });
      // Ending well before the stretch is a dropped listener: restarted by the push-setup check.
      onTime = performance.now() - started >= stretchMs * 0.9;
    } catch (error) {
      log('job.failed', { organisationId: org, connectionId, code: classify(error).code });
    }
    await Promise.all(requests);
    if (onTime) await d.api.call(org, 'DELETE', `${path}/listener`);
    else await d.api.call(org, 'PUT', `${path}/push`, { status: 'failed', code: 'listener-ended' });
  };
}

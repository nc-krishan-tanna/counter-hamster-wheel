/**
 * What every U8 service in `api` receives (logical components): the api pool, the job queue, U7's
 * Notify, the object store, the keyring, the checked connector registry, the install's mode and
 * webhook address, Tenancy's list of active organisations, metrics and the allow-list logger.
 */
import type { Registry } from 'prom-client';
import type { Keyring } from '@ce/db/ai-key-seal';
import type { CheckResult } from '@ce/connectors/check';
import type { Connector } from '@ce/connectors/contract';
import type { InstallMode, Resolver } from '../ai-gateway/index.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import type { Notify } from '../deps.ts';
import type { JobQueue } from '../jobs/job-queue.ts';
import type { IngestionApiMetrics } from '../metrics.ts';
import type { IngestionLog } from './log.ts';
import type { ObjectStore } from './object-store.ts';

export interface IngestionDeps {
  db: Db;
  queue: Pick<JobQueue, 'enqueue'>;
  notify: Notify;
  store: ObjectStore;
  keyring: Keyring;
  /** The checked registry (BR1.1): `api` uses testConnection, describeScopes and verifyPush only. */
  connectors: CheckResult;
  installMode: InstallMode;
  /** `https://<address>` providers call for webhook push; null when the install is not public. */
  callbackBase: string | null;
  /** Tenancy: the active organisations (system role), for the scheduler and start-up. */
  organisations: () => Promise<string[]>;
  registry: Registry;
  log: (line: Record<string, unknown>) => void;
  now?: () => Date;
  /** Test-only resolver for connector calls. */
  resolve?: Resolver;
}

export interface IngestionCore extends Omit<IngestionDeps, 'log' | 'now'> {
  log: IngestionLog;
  metrics: IngestionApiMetrics;
  now: () => Date;
  connector(kindId: string): Connector | undefined;
  inOrg<T>(organisationId: string, fn: (trx: OrgTransaction) => Promise<T>): Promise<T>;
}

export const inOrgOf =
  (db: Db) =>
  <T>(organisationId: string, fn: (trx: OrgTransaction) => Promise<T>) =>
    withOrganisation(db, organisationId, fn);

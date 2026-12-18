/** The api container's entry point: configuration check, then serve; graceful stop on SIGTERM. */
import { BACKLOG_CHECK } from './extraction/index.ts';
import pg from 'pg';
import { buildApp } from './app.ts';
import { createApiAuth } from './auth.ts';
import { loadRegistry } from '@ce/connectors/registry';
import {
  apiConfig,
  apiIngestionConfig,
  installConfigOrExit,
  type ApiConfig,
  type ApiIngestionConfig,
  type InstallConfig,
} from './config.ts';
import { createDb } from './db/pool.ts';
import type { ServiceDeps } from './deps.ts';
import {
  createDailyCheck,
  createFreshnessMetrics,
  DAILY_CHECK,
  startFreshnessTimer,
} from './freshness/index.ts';
import { createApiMetrics } from './metrics.ts';
import { createJobQueue, startBoss } from './jobs/job-queue.ts';
import { createRunner } from './jobs/runner.ts';
import { createAssessJob, REASSESS_JOB, reroute } from './proposals/index.ts';
import { handleUserDeactivated } from './knowledge-graph/index.ts';
import { createNotify } from './notifications/index.ts';
import { createIngestion, createObjectStore, startIngestionScheduler } from './ingestion/index.ts';
import {
  CONVERSATION_EXPIRE,
  createConversationExpiry,
  startConversationExpiryTimer,
} from './query/index.ts';
import { startSimulationTimer } from './simulation/index.ts';
import { activeOrganisations, createOperatorAuth, createSystemDb } from './tenancy/index.ts';

/**
 * Builds and starts the api; `stop` finishes requests in flight and closes the pools. Without
 * `install` (U1 callers) it runs as a self-hosted install with no job queue or system pool.
 */
export async function startApi(
  config: ApiConfig,
  logStream?: { write(line: string): void },
  install?: InstallConfig,
  ingestionSettings?: ApiIngestionConfig,
) {
  const db = createDb(config.databaseUrl);
  const authPool = new pg.Pool({ connectionString: config.databaseUrl, max: 5 });
  authPool.on('error', () => undefined); // an idle client's error; the next query reconnects
  const access = { baseDomain: config.baseDomain, publicPort: config.publicPort };
  const hosted = install?.installMode === 'hosted';
  const boss = install ? await startBoss(config.databaseUrl, 2) : undefined;
  const queue = boss ? createJobQueue(boss) : undefined;
  // U7: one Notify for U2's services, U3's deactivation job and the daily check (C7).
  // U16 (BR6.2): chat deliveries are published only when the chatbot's token is set.
  const chatOn = Boolean(install?.systemTokens.chatbot);
  const notify = queue ? createNotify({ queue, chat: chatOn }) : undefined;
  const auth = createApiAuth({
    pool: authPool,
    db,
    secret: config.authSecret,
    ...access,
    queue,
    google: install?.google,
    microsoft: install?.microsoft,
    ...(hosted ? { oauthProxyURL: `https://${config.baseDomain}` } : {}),
  });
  const sys = install ? createSystemDb(install.systemDatabaseUrl) : undefined;
  const operatorPool =
    hosted && install?.operatorSecret
      ? new pg.Pool({ connectionString: config.databaseUrl, max: 2 })
      : undefined;
  const operatorAuth =
    operatorPool && install?.operatorSecret
      ? createOperatorAuth({
          pool: operatorPool,
          secret: install.operatorSecret,
          baseURL: `https://${install.operatorAddress}`,
          trustedOrigins: [`https://${install.operatorAddress}`],
        })
      : undefined;
  const services: ServiceDeps | undefined =
    install && sys && queue && notify
      ? {
          db,
          sys,
          auth,
          queue,
          notify,
          install: { installMode: install.installMode, hostingRegion: install.hostingRegion },
          now: () => new Date(),
        }
      : undefined;
  const logAs =
    (level: 'info' | 'error') =>
    ({ msg, ...line }: Record<string, unknown>) =>
      app.log[level](line, String(msg));
  // U7: with the system role, the overdue gauge (NFR13.2) is read at every scrape.
  const metrics = createApiMetrics(sys ? { sys, log: logAs('error') } : {});
  // U8: ingestion, when the install's settings and the object-store settings are given.
  const ingestion =
    install && services && ingestionSettings
      ? createIngestion({
          db,
          queue: services.queue,
          notify: services.notify,
          store: createObjectStore(ingestionSettings.objectStore),
          keyring: install.aiKeys,
          connectors: loadRegistry({ testFlag: ingestionSettings.testConnector }),
          installMode: install.installMode,
          callbackBase: `https://${config.baseDomain}${config.publicPort === 443 ? '' : `:${config.publicPort}`}`,
          organisations: () => activeOrganisations(services),
          registry: metrics.registry,
          log: logAs('info'),
        })
      : undefined;
  const app = await buildApp({
    db,
    auth,
    config: access,
    logStream,
    metrics,
    ...(install ? { ai: { keyring: install.aiKeys } } : {}),
    ...(ingestion ? { ingestion } : {}),
    // U19: the Background jobs tab's dead letters; logos go to ingestion's object store.
    ...(queue ? { webAdmin: { jobs: queue } } : {}),
    ...(install && services
      ? {
          u2: {
            services,
            operatorAuth,
            operatorAddress: install.operatorAddress,
            systemTokens: install.systemTokens,
            authSecret: config.authSecret,
          },
        }
      : {}),
  });
  // Review R-04: while self-hosted first-run setup is open, say so at every start.
  if (install?.installMode === 'self-hosted') {
    const open = await db
      .selectFrom('organisations as o')
      .select('o.address')
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('user as u')
              .select('u.id')
              .whereRef('u.organisation_id', '=', 'o.organisation_id')
              .where('u.role', '=', 'Admin'),
          ),
        ),
      )
      .execute();
    for (const o of open)
      app.log.warn(
        { address: o.address },
        'first-run setup is open; finish it before exposing this install',
      );
  }

  // U3: the api runs the job handlers that need the knowledge tables (logical components).
  const runner =
    queue && notify
      ? createRunner({
          queue,
          handlers: {
            'user.deactivated': (job) =>
              handleUserDeactivated(
                {
                  db,
                  notify,
                  reroute: async (trx, ids) => {
                    metrics.reroute.inc(await reroute(trx, ids));
                  },
                },
                job,
              ),
          },
          metrics: { attempts: { inc: () => undefined } },
        })
      : undefined;
  // U7 (scalability design): its own runner, so a long daily check never delays user.deactivated.
  const freshnessRunner =
    queue && notify
      ? createRunner({
          queue,
          handlers: {
            [DAILY_CHECK]: createDailyCheck({
              db,
              queue,
              notify,
              chat: chatOn,
              metrics: createFreshnessMetrics(metrics.registry),
              log: logAs('info'),
            }),
          },
          metrics: { attempts: { inc: () => undefined } },
        })
      : undefined;
  // U8 (W10): the source.* jobs on their own runner, so a long sweep never delays the others.
  const sourceRunner =
    queue && ingestion
      ? createRunner({
          queue,
          handlers: ingestion.contentJobs,
          metrics: { attempts: { inc: () => undefined } },
        })
      : undefined;
  // U6 (BR4.1): `proposal.reassess` on its own runner, so a slow model call never delays the others.
  const proposalRunner = queue
    ? createRunner({
        queue,
        handlers: {
          [REASSESS_JOB]: createAssessJob({
            db,
            assess: app.assessImpact,
            onResult: (result) => metrics.proposalReassess.labels(result).inc(),
          }),
        },
        metrics: { attempts: { inc: () => undefined } },
      })
    : undefined;
  // U14 (WF6): the daily conversation expiry on its own runner.
  const expire = createConversationExpiry({ db, registry: metrics.registry, log: logAs('info') });
  const queryRunner = queue
    ? createRunner({
        queue,
        handlers: {
          [CONVERSATION_EXPIRE]: async (job) => {
            await expire(job);
          },
        },
        metrics: { attempts: { inc: () => undefined } },
      })
    : undefined;
  // U9 (reliability design): the hourly extraction backlog check on its own runner.
  const extractionRunner = queue
    ? createRunner({
        queue,
        handlers: {
          [BACKLOG_CHECK]: async (job) => {
            await app.extraction.backlogCheck(job);
          },
        },
        metrics: { attempts: { inc: () => undefined } },
      })
    : undefined;
  // W1: the registry is checked and recorded before the first request.
  await ingestion?.registerKinds();

  // Listening is the last start-up step: the caller sets its signal handlers as soon as this
  // returns, so nothing slow may run between "listening" and the return.
  await app.listen({ host: '0.0.0.0', port: config.port });
  const stopAlerts = app.alerts.start();
  runner?.start();
  freshnessRunner?.start();
  sourceRunner?.start();
  proposalRunner?.start();
  queryRunner?.start();
  extractionRunner?.start();
  // W1 step 1: started after the runners, stopped before them.
  const timer = services ? startFreshnessTimer({ services, log: logAs('error') }) : undefined;
  const scheduler = ingestion ? startIngestionScheduler(ingestion) : undefined;
  // U17: deletes expired sandboxes every 10 minutes (BR2.5).
  const sandboxTimer = services
    ? startSimulationTimer({ services, log: logAs('error') })
    : undefined;
  // U14 (WF6): enqueues each organisation's daily conversation.expire job.
  const expiryTimer = services
    ? startConversationExpiryTimer({ services, log: logAs('error') })
    : undefined;

  return {
    app,
    async stop() {
      stopAlerts();
      timer?.stop();
      sandboxTimer?.stop();
      expiryTimer?.stop();
      scheduler?.stop();
      await extractionRunner?.stop();
      await queryRunner?.stop();
      await proposalRunner?.stop();
      await sourceRunner?.stop();
      await freshnessRunner?.stop();
      await runner?.stop();
      await app.close();
      await boss?.stop({ graceful: true, wait: true });
      await authPool.end();
      await operatorPool?.end();
      await sys?.destroy();
      await db.destroy();
    },
  };
}

if (import.meta.main) {
  const install = installConfigOrExit();
  let ingestionSettings: ApiIngestionConfig;
  try {
    ingestionSettings = apiIngestionConfig();
  } catch (error) {
    // Names only, never values (NFR5.2).
    console.error((error as Error).message);
    process.exit(1);
  }
  const api = await startApi(apiConfig(), undefined, install, ingestionSettings);
  const shutdown = async (signal: string) => {
    api.app.log.info({ signal }, 'stopping');
    // Finish requests in flight, but never wait more than 10 seconds (reliability design).
    const cap = setTimeout(() => process.exit(1), 10_000);
    cap.unref();
    try {
      await api.stop();
      process.exit(0);
    } catch (error) {
      api.app.log.error(
        { errName: (error as Error).name, errCode: (error as { code?: string }).code },
        'stop failed',
      );
      process.exit(1);
    }
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}

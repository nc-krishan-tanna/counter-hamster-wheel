/** The api container's entry point: configuration check, then serve; graceful stop on SIGTERM. */
import pg from 'pg';
import { buildApp } from './app.ts';
import { createApiAuth } from './auth.ts';
import { apiConfig, installConfigOrExit, type ApiConfig, type InstallConfig } from './config.ts';
import { createDb } from './db/pool.ts';
import { noInboxYet } from './deps.ts';
import { createJobQueue, startBoss } from './jobs/job-queue.ts';
import { createRunner } from './jobs/runner.ts';
import { handleUserDeactivated } from './knowledge-graph/index.ts';
import { createOperatorAuth, createSystemDb } from './tenancy/index.ts';

/**
 * Builds and starts the api; `stop` finishes requests in flight and closes the pools. Without
 * `install` (U1 callers) it runs as a self-hosted install with no job queue or system pool.
 */
export async function startApi(
  config: ApiConfig,
  logStream?: { write(line: string): void },
  install?: InstallConfig,
) {
  const db = createDb(config.databaseUrl);
  const authPool = new pg.Pool({ connectionString: config.databaseUrl, max: 5 });
  authPool.on('error', () => undefined); // an idle client's error; the next query reconnects
  const access = { baseDomain: config.baseDomain, publicPort: config.publicPort };
  const hosted = install?.installMode === 'hosted';
  const boss = install ? await startBoss(config.databaseUrl, 2) : undefined;
  const queue = boss ? createJobQueue(boss) : undefined;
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
  const app = await buildApp({
    db,
    auth,
    config: access,
    logStream,
    ...(install ? { ai: { keyring: install.aiKeys } } : {}),
    ...(install && sys && queue
      ? {
          u2: {
            services: {
              db,
              sys,
              auth,
              queue,
              notify: noInboxYet,
              install: { installMode: install.installMode, hostingRegion: install.hostingRegion },
              now: () => new Date(),
            },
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
  const runner = queue
    ? createRunner({
        queue,
        handlers: {
          'user.deactivated': (job) => handleUserDeactivated({ db, notify: noInboxYet }, job),
        },
        metrics: { attempts: { inc: () => undefined } },
      })
    : undefined;

  // Listening is the last start-up step: the caller sets its signal handlers as soon as this
  // returns, so nothing slow may run between "listening" and the return.
  await app.listen({ host: '0.0.0.0', port: config.port });
  const stopAlerts = app.alerts.start();
  runner?.start();

  return {
    app,
    async stop() {
      stopAlerts();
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
  const api = await startApi(apiConfig(), undefined, installConfigOrExit());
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

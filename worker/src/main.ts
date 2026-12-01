/** The worker container's entry point: runs the registered job types; graceful stop on SIGTERM. */
import { createJobQueue, startBoss } from '@ce/api/jobs/job-queue';
import { mailConfig, workerConfig, type MailConfig } from './config.ts';
import {
  apiLookup,
  createEmailMetrics,
  createEmailSendHandler,
  mailerFor,
} from './mailer/index.ts';
import { createWorkerApp } from './health.ts';
import { createWorkerMetrics } from './metrics.ts';
import { createRunner, JOB_HANDLERS, type JobHandler } from './runner.ts';

/** Starts pg-boss, the runner and the health server; `stop` drains and closes them. */
export async function startWorker(
  config: { databaseUrl: string; port: number; maintenanceIntervalSeconds?: number },
  baseHandlers: Record<string, JobHandler> = JOB_HANDLERS,
  mail?: MailConfig,
) {
  // U2: email.send, with its metrics on the worker's registry (bound once metrics exist).
  let emailSend: JobHandler | undefined;
  const handlers: Record<string, JobHandler> = mail
    ? { ...baseHandlers, 'email.send': (job) => (emailSend as JobHandler)(job) }
    : baseHandlers;
  // The worker is the one process that runs pg-boss maintenance (R-03); pg-boss stamps each run in
  // its version table, so several worker copies take turns rather than all running it.
  const boss = await startBoss(config.databaseUrl, 5, {
    supervise: true,
    maintenanceIntervalSeconds: config.maintenanceIntervalSeconds,
  });
  const metrics = createWorkerMetrics(boss, Object.keys(handlers));
  if (mail)
    emailSend = createEmailSendHandler({
      lookup: apiLookup(mail),
      mailer: mailerFor(mail),
      metrics: createEmailMetrics(metrics.registry),
    });
  const runner = createRunner({ queue: createJobQueue(boss), handlers, metrics });
  const app = createWorkerApp({ boss, metrics });
  runner.start();
  await app.listen({ host: '0.0.0.0', port: config.port });
  return {
    app,
    boss,
    async stop() {
      await app.close();
      await runner.stop();
      await boss.stop({ graceful: true, wait: true });
    },
  };
}

if (import.meta.main) {
  const config = workerConfig();
  let mail: MailConfig;
  try {
    mail = mailConfig();
  } catch (error) {
    // Names only, never values (NFR5.2).
    console.error((error as Error).message);
    process.exit(1);
  }
  const worker = await startWorker(config, JOB_HANDLERS, mail);
  const shutdown = async () => {
    const cap = setTimeout(() => process.exit(1), 10_000);
    cap.unref();
    try {
      await worker.stop();
      process.exit(0);
    } catch {
      process.exit(1);
    }
  };
  process.once('SIGTERM', () => void shutdown());
  process.once('SIGINT', () => void shutdown());
  console.log(
    JSON.stringify({ level: 'info', msg: 'worker ready', types: Object.keys(JOB_HANDLERS) }),
  );
}

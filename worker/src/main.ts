/** The worker container's entry point: runs the registered job types; graceful stop on SIGTERM. */
import type { Registry } from 'prom-client';
import { createJobQueue, startBoss } from '@ce/api/jobs/job-queue';
import { MissingEnvError } from '@ce/db/config';
import { ingestionConfig, mailConfig, workerConfig, type MailConfig } from './config.ts';
import { workerExtraction } from './extraction/index.ts';
import { workerIngestion, type RunnerPool } from './ingestion/index.ts';
import {
  apiLookup,
  createEmailMetrics,
  createEmailSendHandler,
  mailerFor,
} from './mailer/index.ts';
import { createWorkerApp } from './health.ts';
import { createWorkerMetrics } from './metrics.ts';
import { createChatDeliverHandler } from './chat-deliver.ts';
import { createRunner, JOB_HANDLERS, type JobHandler } from './runner.ts';

/** Starts pg-boss, the runners and the health server; `stop` drains and closes them. */
export async function startWorker(
  config: { databaseUrl: string; port: number; maintenanceIntervalSeconds?: number },
  baseHandlers: Record<string, JobHandler> = JOB_HANDLERS,
  mail?: MailConfig,
  ingestion?: { handlers: Record<string, JobHandler>; pools: RunnerPool[]; registry: Registry },
) {
  // U2: email.send, with its metrics on the worker's registry (bound once metrics exist).
  let emailSend: JobHandler | undefined;
  const handlers: Record<string, JobHandler> = {
    ...baseHandlers,
    ...ingestion?.handlers,
    ...(mail ? { 'email.send': (job) => (emailSend as JobHandler)(job) } : {}),
  };
  const pools = ingestion?.pools ?? [];
  // The worker is the one process that runs pg-boss maintenance (R-03); pg-boss stamps each run in
  // its version table, so several worker copies take turns rather than all running it.
  const boss = await startBoss(config.databaseUrl, 5, {
    supervise: true,
    maintenanceIntervalSeconds: config.maintenanceIntervalSeconds,
  });
  const metrics = createWorkerMetrics(
    boss,
    [...Object.keys(handlers), ...pools.flatMap((p) => Object.keys(p.handlers))],
    ingestion?.registry,
  );
  if (mail)
    emailSend = createEmailSendHandler({
      lookup: apiLookup(mail),
      mailer: mailerFor(mail),
      metrics: createEmailMetrics(metrics.registry),
    });
  const queue = createJobQueue(boss);
  const runner = createRunner({ queue, handlers, metrics });
  // U8: one runner per slot, one job at a time (scalability design).
  const slots = pools.flatMap((p) =>
    Array.from({ length: p.slots }, () =>
      createRunner({ queue, handlers: p.handlers, metrics, batchSize: 1 }),
    ),
  );
  const app = createWorkerApp({ boss, metrics });
  runner.start();
  for (const s of slots) s.start();
  await app.listen({ host: '0.0.0.0', port: config.port });
  return {
    app,
    boss,
    async stop() {
      await app.close();
      await Promise.all([runner.stop(), ...slots.map((s) => s.stop())]);
      await boss.stop({ graceful: true, wait: true });
    },
  };
}

if (import.meta.main) {
  const config = workerConfig();
  let mail: MailConfig;
  let ingestion: ReturnType<typeof workerIngestion>;
  try {
    mail = mailConfig();
    const keys = process.env.AI_KEY_ENCRYPTION_KEYS;
    if (!keys) throw new MissingEnvError(['AI_KEY_ENCRYPTION_KEYS']);
    ingestion = workerIngestion({
      ...ingestionConfig(),
      apiUrl: mail.apiUrl,
      systemToken: mail.systemToken,
      keys,
      installMode: process.env.INSTALL_MODE === 'hosted' ? 'hosted' : 'self-hosted',
      testConnector: process.env.INGESTION_TEST_CONNECTOR === 'true',
    });
  } catch (error) {
    // Names only, never values (NFR5.2); a malformed keyring is reported by name.
    console.error(
      error instanceof MissingEnvError
        ? error.message
        : 'Missing required environment variables: AI_KEY_ENCRYPTION_KEYS',
    );
    process.exit(1);
  }
  // U9 (PD1): the extraction pools beside U8's, on the same registry and object store.
  const extraction = workerExtraction({
    apiUrl: mail.apiUrl,
    systemToken: mail.systemToken,
    objectStore: ingestionConfig().objectStore,
    registry: ingestion.registry,
  });
  // U16 RD2: chat delivery runs only where the chatbot is configured; otherwise the job type is unknown.
  const chatbotUrl = process.env.CHATBOT_INTERNAL_URL;
  const chatbotToken = process.env.SYSTEM_TOKEN_CHATBOT;
  const handlers: Record<string, JobHandler> =
    chatbotUrl && chatbotToken
      ? {
          ...JOB_HANDLERS,
          'notification.deliver': createChatDeliverHandler({
            chatbotUrl,
            systemToken: chatbotToken,
          }),
        }
      : JOB_HANDLERS;
  const worker = await startWorker(config, handlers, mail, {
    ...ingestion,
    pools: [...ingestion.pools, ...extraction.pools],
  });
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

/** Wires the chatbot's parts from its configuration (SD8). Tests pass stand-in addresses and a token validator. */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { createApiClient } from './api-client.ts';
import { createFlow } from './answer.ts';
import type { ChatbotConfig } from './config.ts';
import { createDedupe } from './dedupe.ts';
import { createDeliver } from './deliver.ts';
import { createGapHandler } from './gap.ts';
import { createOutbound } from './http.ts';
import { createKeyStore } from './keys.ts';
import { createMetrics } from './metrics.ts';
import { createQueue } from './queue.ts';
import { createReplier } from './reply/index.ts';
import { privateApp, publicApp } from './routes.ts';
import { sdkValidator, type TeamsValidator } from './verify/teams.ts';

export const REPORT_EVERY_MS = 15_000;

export interface Chatbot {
  publicApp: FastifyInstance;
  privateApp: FastifyInstance;
  /** Sends one report to the api now (the timer calls this). */
  report(): Promise<void>;
  /** Stops taking work, lets running answers finish (up to `graceMs`), then closes both listeners. */
  stop(graceMs?: number): Promise<void>;
}

export function buildChatbot(
  config: ChatbotConfig,
  options: { validateTeams?: TeamsValidator; reportEveryMs?: number } = {},
): Chatbot {
  const api = createApiClient({ baseUrl: config.apiUrl, token: config.systemToken ?? '' });
  const queue = createQueue();
  const metrics = createMetrics({ copyId: randomUUID(), queue: () => queue.size() });
  const outbound = createOutbound({
    slackApiUrl: config.slackApiUrl,
    allowTestHosts: config.allowTestHosts,
  });

  // BR5.6: tell the api when a link's keys start or stop working, once per change.
  const organisationOf = new Map<string, string>();
  const lastStatus = new Map<string, boolean>();
  const replier = createReplier({
    outbound,
    slackApiUrl: config.slackApiUrl,
    teamsLoginUrl: config.teamsLoginUrl,
    onKeyResult(linkId, ok) {
      const organisationId = organisationOf.get(linkId);
      if (!organisationId || lastStatus.get(linkId) === ok) return;
      lastStatus.set(linkId, ok);
      void api
        .health(organisationId, linkId, ok ? 'active' : 'failing')
        .catch(() => lastStatus.delete(linkId));
    },
  });

  const keys = createKeyStore({
    lookup: (address, platform) => api.lookup(address, platform, AbortSignal.timeout(3_000)),
    onResult: (result) => metrics.lookup(result),
  });
  const flow = createFlow({ api, replier, metrics });
  const deps = {
    systemToken: config.systemToken,
    api,
    keys,
    dedupe: createDedupe(),
    queue,
    flow,
    gap: createGapHandler({ api, replier }),
    deliver: createDeliver({ api, replier }),
    replier,
    metrics,
    validateTeams: options.validateTeams ?? sdkValidator(),
    allowTestHosts: config.allowTestHosts,
    rememberOrganisation: (linkId: string, organisationId: string) =>
      void organisationOf.set(linkId, organisationId),
  };

  const pub = publicApp(deps);
  const priv = privateApp(deps);
  const report = async () => {
    if (!config.systemToken) return;
    await api.observations(metrics.report(), AbortSignal.timeout(5_000)).catch(() => undefined);
  };
  const timer = setInterval(() => void report(), options.reportEveryMs ?? REPORT_EVERY_MS);
  timer.unref();

  return {
    publicApp: pub,
    privateApp: priv,
    report,
    async stop(graceMs = 8_000) {
      clearInterval(timer);
      await pub.close(); // no new webhooks; answers already queued keep going
      await Promise.race([queue.idle(), new Promise((r) => setTimeout(r, graceMs).unref())]);
      await priv.close();
    },
  };
}

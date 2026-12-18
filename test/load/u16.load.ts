/**
 * U16 load scenario (performance design PD5, NFR4.1). A stand-in Slack signs 50 questions a minute
 * for 2 minutes (under U14's 60-a-minute organisation cap) from 20 Slack users into a real
 * `chatbot` process, which answers through a real `api` holding 10,000 items, with a stub AI
 * model. Nothing reaches Slack or an AI provider.
 *
 *   npx vitest run --coverage.enabled=false test/load/u16.load.ts
 *
 * Targets (a miss fails the test, which fails the `load-u16` CI job and blocks the merge):
 *   - step 1 (the closest item, posted to the asker) p95 under 5 s
 *   - acknowledgement of the webhook p99 under 1 s
 *   - no `error` outcome
 *   - the chatbot's resident memory under 150 MB and its CPU under 5% of one core, both read from
 *     its own private `/metrics` (CPU: the increase over the run divided by the run's duration)
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request, type Server } from 'node:http';
import { createServer as createTcp, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseKeyring } from '../../api/src/ai-gateway/seal.ts';
import { SYSTEM_TOKENS, u2Api, type U2Api } from '../../api/test/http/u2-harness.ts';
import { saveModel, u14Replies } from '../../api/test/query/api-helpers.ts';
import { slackSignature } from '../../chatbot/src/verify/slack.ts';
import { standIn, type StandIn } from '../../chatbot/test/helpers.ts';
import { startStubProvider, type StubProvider } from '../stub-model-provider.ts';

const ROOT = new URL('../../', import.meta.url).pathname;

const ITEMS = 10_000;
const USERS = 20;
const QUESTIONS_PER_MINUTE = 50;
const MINUTES = 2;
const QUESTIONS = QUESTIONS_PER_MINUTE * MINUTES;
const TEAM = 'T-U16-LOAD';
const SIGNING_SECRET = randomBytes(16).toString('hex');

/** PD5. */
const TARGETS = { stepOneP95Seconds: 5, ackP99Seconds: 1, memoryMb: 150, cpuShare: 0.05 };

const percentile = (samples: number[], q: number) => {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * q) - 1)]!;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  const server = createTcp();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

/** The chatbot reaches the api as `api` (the internal address), which is a Host header here. */
async function hostProxy(target: string) {
  const to = new URL(target);
  const server = createServer((req, res) => {
    const forward = request(
      {
        host: to.hostname,
        port: to.port,
        method: req.method,
        path: req.url,
        headers: { ...req.headers, host: 'api' },
      },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    forward.on('error', () => res.destroy());
    req.pipe(forward);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

/** One request to the chatbot's public port as Slack would send it; resolves with the status and seconds. */
function post(port: number, path: string, body: string, headers: Record<string, string>) {
  const started = performance.now();
  return new Promise<{ status: number; seconds: number }>((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: { host: 'acme.localhost', 'content-length': Buffer.byteLength(body), ...headers },
      },
      (res) => {
        res.resume();
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, seconds: (performance.now() - started) / 1000 }),
        );
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

async function metric(privatePort: number, name: string, label = '') {
  const res = await fetch(`http://127.0.0.1:${privatePort}/metrics`);
  const text = await res.text();
  const line = text.split('\n').find((l) => l.startsWith(`${name}${label}`) && !l.startsWith('#'));
  return line ? Number(line.split(' ').at(-1)) : 0;
}

describe('U16 chat assistant at 50 questions a minute', () => {
  let f: U2Api;
  let stub: StubProvider;
  let slack: StandIn;
  let proxy: Server;
  let bot: ChildProcess;
  let publicPort: number;
  let privatePort: number;
  /** When Slack first heard back about a question (by its thread), in `performance.now()` ms. */
  const firstReply = new Map<string, number>();

  beforeAll(async () => {
    stub = await startStubProvider();
    stub.respond = u14Replies;
    f = await u2Api({
      ai: {
        keyring: parseKeyring(`1:${randomBytes(32).toString('base64')}`),
        providerBaseURL: { anthropic: `${stub.url}/v1` },
      },
      chat: {
        checker: {
          checkSlack: async () => ({ workspaceId: TEAM, name: 'Load workspace' }),
          checkTeams: async () => undefined,
        },
      },
    });
    const owner = await f.ownerCookie('acme');
    await saveModel(f, owner);

    // 10,000 approved items with their search rows (the same shape as the U3 fixture, one version each).
    const org = f.s.acme.organisationId;
    const ownerId = f.s.acme.ownerId;
    const words = ['invoice', 'travel', 'refund', 'payroll', 'supplier', 'discount', 'contract'];
    await f.su(
      `WITH g AS (
         SELECT n, gen_random_uuid() AS item_id, gen_random_uuid() AS version_id, gen_random_uuid() AS proposal_id
           FROM generate_series(1, $3) n),
       p AS (
         INSERT INTO proposals (proposal_id, organisation_id, kind, item_id, base_version_id, changes, reason, origin, proposer_kind, proposer_id, status, idempotency_key, request_hash)
         SELECT proposal_id, $1, 'create', item_id, NULL, '{}', 'load', 'person', 'user', $2, 'approved', proposal_id::text, 'h'
           FROM g),
       i AS (
         INSERT INTO items (item_id, organisation_id, type, current_version_id, last_reviewed_at, last_reviewed_by)
         SELECT item_id, $1, 'process', version_id, now() - (n % 200) * interval '1 day', $2 FROM g)
       INSERT INTO item_versions (version_id, organisation_id, item_id, version_number, title, content, owners, sources, proposal_id, approved_by, approved_at, proposed_by, reason, review_period_days, type_version)
       SELECT version_id, $1, item_id, 1, ($4::text[])[1 + n % 7] || ' rule ' || n,
              'Content of rule ' || n || ' about ' || ($4::text[])[1 + (n * 3) % 7],
              $5::jsonb, '[{"kind":"system","title":"load"}]', proposal_id, $2, now(), $2, 'load', 90, 1
         FROM g`,
      [org, ownerId, ITEMS, words, JSON.stringify([{ kind: 'user', ref_id: ownerId }])],
    );
    await f.su(
      `INSERT INTO item_search (organisation_id, item_id, document)
       SELECT i.organisation_id, i.item_id, item_search_document(v.title, v.why, v.content, v.type_fields)
         FROM items i JOIN item_versions v ON v.version_id = i.current_version_id WHERE i.organisation_id = $1`,
      [org],
    );

    // The Slack app, linked the way an Admin does it, and 20 Slack users already matched to the two
    // seeded people (a recent match, so no question needs a profile lookup first).
    const linked = await f.call({
      method: 'POST',
      url: '/v1/chat-workspaces',
      org: 'acme',
      cookie: owner,
      body: {
        platform: 'slack',
        credentials: { botToken: `xoxb-load-${randomUUID()}`, signingSecret: SIGNING_SECRET },
      },
    });
    expect(linked.statusCode, linked.body).toBe(201);
    const linkId = (linked.json() as { chatWorkspace: { chatWorkspaceLinkId: string } })
      .chatWorkspace.chatWorkspaceLinkId;
    for (let u = 0; u < USERS; u += 1)
      await f.su(
        `INSERT INTO chat_identity_links (organisation_id, chat_workspace_link_id, external_user_id, email, refreshed_at)
         VALUES ($1, $2, $3, $4, now())`,
        [
          org,
          linkId,
          `ULOAD${u}`,
          (u % 2 ? f.s.acme.contributorEmail : f.s.acme.ownerEmail).toLowerCase(),
        ],
      );

    // The api on a real port, and a stand-in Slack that notes when each thread was first answered.
    await f.app.listen({ host: '127.0.0.1', port: 0 });
    proxy = await hostProxy(`http://127.0.0.1:${(f.app.server.address() as AddressInfo).port}`);
    const noteReply = (request: { body?: unknown }) => {
      const thread = (request.body as { thread_ts?: string } | undefined)?.thread_ts;
      if (thread && !firstReply.has(thread)) firstReply.set(thread, performance.now());
      return { ok: true };
    };
    slack = await standIn({
      'POST /api/chat.postEphemeral': noteReply,
      'POST /api/chat.postMessage': noteReply,
      'GET /api/users.info': () => ({
        ok: true,
        user: { profile: { email: f.s.acme.ownerEmail } },
      }),
    });

    publicPort = await freePort();
    privatePort = await freePort();
    bot = spawn(process.execPath, [join(ROOT, 'chatbot/src/main.ts')], {
      cwd: ROOT,
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'test',
        CHAT_ALLOW_TEST_HOSTS: '1',
        API_INTERNAL_URL: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
        SYSTEM_TOKEN_CHATBOT: SYSTEM_TOKENS.chatbot,
        SLACK_API_URL: `${slack.url}/api`,
        PORT: String(publicPort),
        PRIVATE_PORT: String(privatePort),
      },
    });
    const deadline = Date.now() + 60_000;
    for (;;) {
      if (bot.exitCode !== null) throw new Error('the chatbot did not start');
      if (Date.now() > deadline) throw new Error('the chatbot did not become ready');
      const up = await fetch(`http://127.0.0.1:${privatePort}/health`).then(
        (r) => r.ok,
        () => false,
      );
      if (up) break;
      await sleep(200);
    }
  }, 5 * 60_000);

  afterAll(async () => {
    if (bot && bot.exitCode === null) {
      bot.kill('SIGTERM');
      await once(bot, 'exit');
    }
    await proxy?.close();
    await slack?.close();
    await f?.close();
    await stub?.close();
  }, 60_000);

  it(
    'meets the step 1, acknowledgement, error, memory and CPU targets',
    async () => {
      const words = ['invoice', 'travel', 'refund', 'payroll', 'supplier', 'discount', 'contract'];
      const interval = 60_000 / QUESTIONS_PER_MINUTE;
      const epoch = Math.floor(Date.now() / 1000);
      const sentAt = new Map<string, number>();
      const acks: number[] = [];
      const statuses: number[] = [];

      // Warm the key lookup so the measured run is the steady state, not the first request.
      const cpuBefore = await metric(privatePort, 'process_cpu_seconds_total');
      const wallBefore = performance.now();

      const started = performance.now();
      const pending: Promise<void>[] = [];
      for (let i = 0; i < QUESTIONS; i += 1) {
        const due = started + i * interval;
        await sleep(Math.max(0, due - performance.now()));
        const n = (i * 37) % ITEMS;
        const ts = `${epoch}.${String(i).padStart(6, '0')}`;
        const body = JSON.stringify({
          type: 'event_callback',
          team_id: TEAM,
          event_id: `Ev${randomUUID()}`,
          event: {
            type: 'app_mention',
            channel: 'CLOAD',
            user: `ULOAD${i % USERS}`,
            text: `<@UBOT> what is the ${words[n % 7]} rule ${n}?`,
            ts,
          },
        });
        const stamp = String(Math.floor(Date.now() / 1000));
        sentAt.set(ts, performance.now());
        pending.push(
          post(publicPort, '/chat/slack/events', body, {
            'content-type': 'application/json',
            'x-slack-request-timestamp': stamp,
            'x-slack-signature': slackSignature(SIGNING_SECRET, stamp, body),
          }).then((r) => {
            acks.push(r.seconds);
            statuses.push(r.status);
          }),
        );
      }
      await Promise.all(pending);

      // Let the answers finish: every thread heard from, and nothing running or waiting.
      const drain = Date.now() + 60_000;
      while (Date.now() < drain) {
        const idle =
          (await metric(privatePort, 'ce_chat_queue_running')) === 0 &&
          (await metric(privatePort, 'ce_chat_queue_waiting')) === 0;
        if (idle && firstReply.size >= QUESTIONS) break;
        await sleep(250);
      }

      const stepOne = [...sentAt].flatMap(([ts, at]) => {
        const heard = firstReply.get(ts);
        return heard === undefined ? [] : [(heard - at) / 1000];
      });
      const wallSeconds = (performance.now() - wallBefore) / 1000;
      const cpuShare =
        ((await metric(privatePort, 'process_cpu_seconds_total')) - cpuBefore) / wallSeconds;
      const memoryMb = (await metric(privatePort, 'process_resident_memory_bytes')) / (1024 * 1024);
      const errors = await metric(
        privatePort,
        'ce_chat_questions_total',
        '{platform="slack",outcome="error"}',
      );
      const answered = await metric(
        privatePort,
        'ce_chat_questions_total',
        '{platform="slack",outcome="answered"}',
      );

      const result = {
        stepOneP95: percentile(stepOne, 0.95),
        ackP99: percentile(acks, 0.99),
        memoryMb,
        cpuShare,
        errors,
        answered,
      };
      console.log(
        `U16 load: step 1 p95 ${result.stepOneP95.toFixed(2)} s, ack p99 ${result.ackP99.toFixed(3)} s, ` +
          `memory ${memoryMb.toFixed(0)} MB, CPU ${(cpuShare * 100).toFixed(2)}% of a core, ` +
          `${answered} answered, ${errors} errors, over ${QUESTIONS} questions`,
      );

      expect(statuses.every((s) => s === 200)).toBe(true);
      expect(acks).toHaveLength(QUESTIONS);
      expect(stepOne, 'every question was answered in Slack').toHaveLength(QUESTIONS);
      expect(result.stepOneP95).toBeLessThan(TARGETS.stepOneP95Seconds);
      expect(result.ackP99).toBeLessThan(TARGETS.ackP99Seconds);
      expect(errors).toBe(0);
      expect(memoryMb).toBeLessThan(TARGETS.memoryMb);
      expect(cpuShare).toBeLessThan(TARGETS.cpuShare);
    },
    10 * 60_000,
  );
});

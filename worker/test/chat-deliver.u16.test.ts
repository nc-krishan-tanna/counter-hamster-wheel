import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Job } from '@ce/api/jobs/job-queue';
import { createChatDeliverHandler } from '../src/chat-deliver.ts';

const job = (payload: object = { notificationId: 'n1' }): Job => ({
  jobId: 'notification.deliver/1',
  organisationId: '22222222-2222-4222-8222-222222222222',
  type: 'notification.deliver',
  version: 1,
  payload,
  attempts: 1,
  maxAttempts: 3,
  createdAt: new Date(),
  runAfter: new Date(),
});

/** Step 9 (RD2): the worker hands `notification.deliver` to the chatbot and retries what it should. */
describe('notification.deliver handler', () => {
  let server: Server;
  let url: string;
  let answer = { status: 200 };
  const seen: { auth?: string; body: unknown }[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen.push({ auth: req.headers.authorization, body: JSON.parse(body) });
        res.writeHead(answer.status).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const handler = () => createChatDeliverHandler({ chatbotUrl: url, systemToken: 'tok' });

  it('sends the ids with the system token and finishes on 200 or 410', async () => {
    answer = { status: 200 };
    await handler()(job());
    answer = { status: 410 };
    await handler()(job());
    expect(seen[0]).toEqual({
      auth: 'Bearer tok',
      body: { organisationId: '22222222-2222-4222-8222-222222222222', notificationId: 'n1' },
    });
    expect(seen).toHaveLength(2);
  });

  it('retries on 503, 429 and when the chatbot is unreachable', async () => {
    for (const status of [503, 429]) {
      answer = { status };
      await expect(handler()(job())).rejects.toMatchObject({ retryable: true });
    }
    await expect(
      createChatDeliverHandler({ chatbotUrl: 'http://127.0.0.1:1', systemToken: 'tok' })(job()),
    ).rejects.toMatchObject({ code: 'chatbot-unreachable', retryable: true });
  });

  it('dead-letters a malformed payload and a refusal from the chatbot', async () => {
    await expect(handler()(job({ other: 1 }))).rejects.toMatchObject({
      code: 'bad-payload',
      retryable: false,
    });
    for (const status of [401, 422]) {
      answer = { status };
      await expect(handler()(job())).rejects.toMatchObject({
        code: `chatbot-${status}`,
        retryable: false,
      });
    }
  });
});

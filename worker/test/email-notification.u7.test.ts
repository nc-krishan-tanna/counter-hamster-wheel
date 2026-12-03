import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Registry } from 'prom-client';
import type { Job } from '@ce/api/jobs/job-queue';
import {
  createEmailMetrics,
  createEmailSendHandler,
  mailpitMailer,
  type EmailMessage,
} from '../src/mailer/index.ts';

/** U7 W2 steps 4 and 5 (BR2.3): the worker's email.send handler serves kind `notification`. */
const job = (payload: object): Job => ({
  jobId: 'email.send/7',
  organisationId: '22222222-2222-4222-8222-222222222222',
  type: 'email.send',
  version: 1,
  payload,
  attempts: 1,
  maxAttempts: 3,
  createdAt: new Date(),
  runAfter: new Date(),
});

describe('email.send of kind notification', () => {
  let server: Server;
  let mailpit: string;
  const received: { url?: string; body: Record<string, unknown> }[] = [];

  beforeAll(async () => {
    // Stands in for Mailpit's send API, as in U2's email tests.
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        received.push({ url: req.url, body: JSON.parse(body) as Record<string, unknown> });
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"ID":"1"}');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    mailpit = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const setup = (found: EmailMessage | null) => {
    const registry = new Registry();
    const metrics = createEmailMetrics(registry);
    const lookup = vi.fn(async () => found);
    const handler = createEmailSendHandler({
      lookup,
      mailer: mailpitMailer({ url: mailpit, from: 'noreply@ce.example' }),
      metrics,
    });
    const sent = async () =>
      (await registry.getMetricsAsJSON())
        .find((m) => m.name === 'ce_email_jobs_total')
        ?.values.find((v) => v.labels.kind === 'notification' && v.labels.result === 'sent')
        ?.value ?? 0;
    return { handler, lookup, sent };
  };

  it('looks the notification up and sends it through Mailpit', async () => {
    const message = {
      to: 'owner@acme.example',
      subject: '"Refund rule" needs review',
      text: 'Open it',
    };
    const s = setup(message);
    const before = received.length;
    await s.handler(job({ kind: 'notification', subjectId: 'n-1' }));
    expect(s.lookup).toHaveBeenCalledWith(
      '22222222-2222-4222-8222-222222222222',
      'notification',
      'n-1',
    );
    expect(received.slice(before)).toEqual([
      {
        url: '/api/v1/send',
        body: {
          From: { Email: 'noreply@ce.example' },
          To: [{ Email: 'owner@acme.example' }],
          Subject: message.subject,
          Text: 'Open it',
        },
      },
    ]);
    expect(await s.sent()).toBe(1);
  });

  it('finishes without sending when the lookup answers null', async () => {
    const s = setup(null);
    const before = received.length;
    await expect(
      s.handler(job({ kind: 'notification', subjectId: 'n-2' })),
    ).resolves.toBeUndefined();
    expect(received.length).toBe(before);
    expect(await s.sent()).toBe(0);
  });

  it('still refuses extra payload fields for the new kind', async () => {
    const s = setup(null);
    await expect(
      s.handler(job({ kind: 'notification', subjectId: 'n-3', to: 'x@y.example' })),
    ).rejects.toMatchObject({ retryable: false });
    expect(s.lookup).not.toHaveBeenCalled();
  });
});

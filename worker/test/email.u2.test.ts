import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Registry } from 'prom-client';
import type { Job } from '@ce/api/jobs/job-queue';
import {
  apiLookup,
  createEmailSendHandler,
  createEmailMetrics,
  MailerError,
  mailpitMailer,
  resendMailer,
  type EmailMessage,
  type Mailer,
} from '../src/mailer/index.ts';

/** NFR10.2, NFR2.4, NFR13.3: email.send reads the address at send time and retries sensibly. */
const job = (payload: object, attempts = 1): Job => ({
  jobId: 'email.send/1',
  organisationId: '11111111-1111-4111-8111-111111111111',
  type: 'email.send',
  version: 1,
  payload,
  attempts,
  maxAttempts: 3,
  createdAt: new Date(),
  runAfter: new Date(),
});

const message: EmailMessage = { to: 'person@x.example', subject: 'Invited', text: 'link' };

function setup(send: Mailer['send'], found: EmailMessage | null = message) {
  const registry = new Registry();
  const metrics = createEmailMetrics(registry);
  const lookup = vi.fn(async () => found);
  const sent: EmailMessage[] = [];
  const mailer: Mailer = {
    async send(m, signal) {
      await send(m, signal);
      sent.push(m);
    },
  };
  const handler = createEmailSendHandler({ lookup, mailer, metrics, timeoutMs: 50 });
  const count = async (result: string) =>
    (await registry.getMetricsAsJSON())
      .find((m) => m.name === 'ce_email_jobs_total')
      ?.values.filter((v) => v.labels.result === result)
      .reduce((s, v) => s + v.value, 0) ?? 0;
  return { handler, lookup, sent, count };
}

describe('email.send handler', () => {
  it('reads the address at send time and sends', async () => {
    const s = setup(async () => undefined);
    await s.handler(job({ kind: 'invitation', subjectId: 'inv-1' }));
    expect(s.lookup).toHaveBeenCalledWith(
      '11111111-1111-4111-8111-111111111111',
      'invitation',
      'inv-1',
    );
    expect(s.sent).toEqual([message]);
    expect(await s.count('sent')).toBe(1);
  });

  it('sends nothing for an erased person (no address any more) and completes', async () => {
    const s = setup(async () => undefined, null);
    await s.handler(job({ kind: 'verification', subjectId: 'user-1' }));
    expect(s.sent).toEqual([]);
  });

  it('retries a provider 429 or 5xx, and counts the last attempt as dead-lettered', async () => {
    const s = setup(async () => Promise.reject(new MailerError(503)));
    await expect(s.handler(job({ kind: 'invitation', subjectId: 'x' }))).rejects.toMatchObject({
      retryable: true,
    });
    await expect(s.handler(job({ kind: 'invitation', subjectId: 'x' }, 3))).rejects.toMatchObject({
      retryable: true,
    });
    expect(await s.count('retried')).toBe(1);
    expect(await s.count('dead_lettered')).toBe(1);
    const limited = setup(async () => Promise.reject(new MailerError(429)));
    await expect(
      limited.handler(job({ kind: 'invitation', subjectId: 'x' })),
    ).rejects.toMatchObject({ retryable: true });
  });

  it('dead-letters a provider 4xx at once', async () => {
    const s = setup(async () => Promise.reject(new MailerError(422)));
    await expect(s.handler(job({ kind: 'invitation', subjectId: 'x' }))).rejects.toMatchObject({
      retryable: false,
    });
    expect(await s.count('dead_lettered')).toBe(1);
  });

  it('gives up on a provider call after the timeout, as retryable', async () => {
    const s = setup(
      (_m, signal) =>
        new Promise((_r, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
    );
    await expect(s.handler(job({ kind: 'invitation', subjectId: 'x' }))).rejects.toMatchObject({
      retryable: true,
      code: 'mail-timeout',
    });
  });

  it('accepts ids only in the payload', async () => {
    const s = setup(async () => undefined);
    await expect(
      s.handler(job({ kind: 'invitation', subjectId: 'x', email: 'a@x.example' })),
    ).rejects.toMatchObject({ retryable: false });
    await expect(s.handler(job({ kind: 'newsletter', subjectId: 'x' }))).rejects.toMatchObject({
      retryable: false,
    });
    expect(s.sent).toEqual([]);
  });
});

describe('adapters', () => {
  let server: Server;
  let base: string;
  const seen: { url?: string; headers: IncomingMessage['headers']; body: string }[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen.push({ url: req.url, headers: req.headers, body });
        if (req.url?.includes('missing')) return res.writeHead(404).end();
        if (req.url?.includes('broken')) return res.writeHead(500).end();
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(message));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('apiLookup calls the internal address with the system credential and the organisation', async () => {
    const lookup = apiLookup({ apiUrl: base, systemToken: 'sys-token' });
    expect(await lookup('org-1', 'invitation', 'inv-1')).toEqual(message);
    const last = seen.at(-1)!;
    expect(last.url).toBe('/internal/emails/invitation/inv-1');
    expect(last.headers.authorization).toBe('Bearer sys-token');
    expect(last.headers['x-organisation-id']).toBe('org-1');
    expect(await lookup('org-1', 'invitation', 'missing')).toBeNull();
    await expect(lookup('org-1', 'invitation', 'broken')).rejects.toMatchObject({
      retryable: true,
    });
  });

  it('mailpitMailer posts the message to Mailpit', async () => {
    await mailpitMailer({ url: base, from: 'noreply@ce.example' }).send(
      message,
      new AbortController().signal,
    );
    expect(seen.at(-1)!.url).toBe('/api/v1/send');
    expect(JSON.parse(seen.at(-1)!.body)).toMatchObject({
      From: { Email: 'noreply@ce.example' },
      To: [{ Email: message.to }],
      Subject: message.subject,
    });
  });

  it('resendMailer maps a provider error to its status', async () => {
    const client = {
      emails: {
        send: vi.fn(async () => ({
          data: null,
          error: { statusCode: 429, name: 'rate_limit_exceeded', message: 'slow down' },
        })),
      },
    };
    await expect(
      resendMailer({ client, from: 'noreply@ce.example' }).send(
        message,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ status: 429 });
    client.emails.send.mockResolvedValueOnce({ data: { id: 'e1' } as never, error: null as never });
    await expect(
      resendMailer({ client, from: 'noreply@ce.example' }).send(
        message,
        new AbortController().signal,
      ),
    ).resolves.toBeUndefined();
  });
});

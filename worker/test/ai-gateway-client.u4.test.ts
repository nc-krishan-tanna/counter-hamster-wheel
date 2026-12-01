import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API_WAIT_MS, createAiGatewayClient } from '../src/ai-gateway-client.ts';

const ORG = '11111111-1111-4111-8111-111111111111';
const TOKEN = 'worker-token-for-tests-only-0123456789';
const schema = z.object({ title: z.string(), tags: z.array(z.string()) });

/** C3, C5, W4 (BR3.8): the worker's client forwards to api's internal route and checks the reply. */
describe('worker AI gateway client', () => {
  let server: Server;
  let url: string;
  let answer: { status: number; body: unknown; delayMs?: number };
  const seen: {
    headers: IncomingMessage['headers'];
    path: string;
    body: Record<string, unknown>;
  }[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        seen.push({
          headers: req.headers,
          path: req.url ?? '',
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
        });
        setTimeout(() => {
          if (res.destroyed) return;
          res.writeHead(answer.status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(answer.body));
        }, answer.delayMs ?? 0);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });
  beforeEach(() => {
    seen.length = 0;
    answer = { status: 200, body: { status: 'ok', output: { title: 'T', tags: ['a'] } } };
  });

  const client = (waitMs?: number, apiUrl = url) =>
    createAiGatewayClient({
      apiUrl,
      systemToken: TOKEN,
      ...(waitMs ? { waitMs } : {}),
    }).forOrganisation(ORG);

  it('sends the C5 input with the zod schema as JSON Schema, the credential and the organisation', async () => {
    const r = await client().complete({
      task: 'extract',
      prompt: 'p',
      outputSchema: schema,
      timeoutMs: 20_000,
    });
    expect(r).toEqual({ status: 'ok', output: { title: 'T', tags: ['a'] } });
    expect(seen[0]?.path).toBe('/internal/ai/complete');
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers['x-organisation-id']).toBe(ORG);
    expect(seen[0]?.body).toEqual({
      task: 'extract',
      prompt: 'p',
      timeoutMs: 20_000,
      outputJsonSchema: z.toJSONSchema(schema),
    });
    expect(JSON.stringify(seen[0]?.body)).not.toContain(ORG);
  });

  it('checks the reply against the original zod schema: invalid-output on a mismatch', async () => {
    answer.body = { status: 'ok', output: { title: 7, tags: 'not a list', secret: 'reply 4f1d' } };
    const r = await client().complete({ task: 'extract', prompt: 'p', outputSchema: schema });
    expect(r.status).toBe('invalid-output');
    expect(r.status === 'invalid-output' && r.detail).toMatch(/title.*tags|tags.*title/);
    expect(JSON.stringify(r)).not.toContain('4f1d');
  });

  it('passes rate-limited and every other result back unchanged, so a job defers (C3)', async () => {
    for (const body of [
      { status: 'unavailable', reason: 'rate-limited' },
      { status: 'unavailable', reason: 'not-configured' },
      { status: 'invalid-output', detail: 'The reply was larger than 1 MB.' },
    ]) {
      answer.body = body;
      expect(await client().complete({ task: 'summarise', prompt: 'p' })).toEqual(body);
    }
  });

  it('waits 35 seconds by default, then reports unavailable/connection', async () => {
    expect(API_WAIT_MS).toBe(35_000);
    answer.delayMs = 2_000;
    const started = Date.now();
    expect(await client(300).complete({ task: 'extract', prompt: 'p' })).toEqual({
      status: 'unavailable',
      reason: 'connection',
    });
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it('api down, refusing, or answering nonsense gives unavailable/connection', async () => {
    expect(
      await client(undefined, 'http://127.0.0.1:1').complete({ task: 'extract', prompt: 'p' }),
    ).toEqual({ status: 'unavailable', reason: 'connection' });
    for (const a of [
      { status: 401, body: { code: 'unauthenticated' } },
      { status: 500, body: { code: 'internal' } },
      { status: 200, body: { status: 'great' } },
    ]) {
      answer = a;
      expect(await client().complete({ task: 'extract', prompt: 'p' })).toEqual({
        status: 'unavailable',
        reason: 'connection',
      });
    }
  });
});

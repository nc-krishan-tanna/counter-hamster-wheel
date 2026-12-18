/**
 * Shared test stand-ins for the chatbot: signing like Slack, and recording stand-in servers for
 * the `api`, Slack's Web API and Microsoft's Bot Connector (unit-test-instructions, Mocking).
 */
import { createHmac } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';

export const SIGNING_SECRET = 'test-signing-secret';
export const BOT_TOKEN = 'xoxb-test-token';

/** The same HMAC helper the code uses, with a known secret (unit-test-instructions). */
export function slackHeaders(body: string, secret = SIGNING_SECRET, at = Date.now()) {
  const ts = String(Math.floor(at / 1000));
  const sig = `v0=${createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex')}`;
  return { 'x-slack-request-timestamp': ts, 'x-slack-signature': sig };
}

export interface Recorded {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
}

export interface StandIn {
  app: FastifyInstance;
  url: string;
  calls: Recorded[];
  /** Calls whose path starts with `prefix`. */
  to(prefix: string): Recorded[];
  close(): Promise<void>;
}

type Handler = (request: FastifyRequest, reply: FastifyReply) => unknown;

/** A recording server; `routes` maps `METHOD /path` (Fastify syntax) to a handler. */
export async function standIn(routes: Record<string, Handler>): Promise<StandIn> {
  const app = Fastify();
  const calls: Recorded[] = [];
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_r, b, d) =>
    d(null, b),
  );
  app.addHook('preHandler', async (request) => {
    calls.push({
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: request.body,
    });
  });
  for (const [key, handler] of Object.entries(routes)) {
    const [method, path] = key.split(' ') as [string, string];
    app.route({ method: method as 'GET', url: path, handler });
  }
  await app.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  return {
    app,
    url,
    calls,
    to: (prefix) => calls.filter((c) => c.url.startsWith(prefix)),
    close: () => app.close(),
  };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits until `check` stops throwing (work continues after the acknowledgement). */
export async function eventually<T>(check: () => T, timeoutMs = 3_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      return check();
    } catch (error) {
      if (Date.now() > end) throw error;
      await sleep(10);
    }
  }
}

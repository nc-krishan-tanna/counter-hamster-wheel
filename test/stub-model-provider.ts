/**
 * U4 test double for AI providers (unit-test-instructions.md): an in-process HTTP server speaking
 * the Anthropic Messages format (`POST .../messages`) and the OpenAI-compatible chat format
 * (`POST .../chat/completions`). No real provider is ever called. `mode` switches the next replies
 * to a fault; `requests` records what arrived (method, path, authorisation header, parsed body).
 * `tls` serves HTTPS with a certificate made for one name (`openssl`, test-only CA).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttp, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttps } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type StubMode =
  | 'ok'
  | 'slow'
  | 'stall'
  | '401'
  | '404'
  | '429'
  | '500'
  | 'redirect'
  | 'oversize'
  | 'invalid-json';

export interface StubRequest {
  method: string;
  path: string;
  authorization: string | undefined;
  apiKey: string | undefined;
  host: string | undefined;
  body: Record<string, unknown>;
}

export interface StubProvider {
  /** `http://127.0.0.1:<port>` (or `https://<name>:<port>` with `tls`). */
  url: string;
  port: number;
  /** PEM of the self-signed certificate when served with `tls`. */
  ca?: string;
  mode: StubMode;
  /** The JSON value a successful reply carries (as text, or as the `json` tool's input). */
  reply: unknown;
  /**
   * U5 scripted mode: when set, a successful reply carries `respond(prompt)` instead of `reply`,
   * so a test can script a model that obeys a hidden instruction or one that answers honestly.
   */
  respond?: (prompt: string) => unknown;
  /** Milliseconds the `slow` mode waits before answering. */
  delayMs: number;
  /**
   * U14 scripted delay per task: in `ok` mode, milliseconds to wait before answering this prompt
   * (0 or undefined answers at once), so one task can be slow while another is quick.
   */
  delayFor?: (prompt: string) => number;
  requests: StubRequest[];
  close(): Promise<void>;
}

const OVERSIZE = 1024 * 1024 + 1024;

/** Also used by U8's connector-fetch test. */
export function selfSignedFor(name: string): { key: string; cert: string } {
  const dir = mkdtempSync(join(tmpdir(), 'ce-stub-tls-'));
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        `/CN=${name}`,
        '-addext',
        `subjectAltName=DNS:${name}`,
        '-keyout',
        join(dir, 'key.pem'),
        '-out',
        join(dir, 'cert.pem'),
      ],
      { stdio: 'ignore' },
    );
    return {
      key: readFileSync(join(dir, 'key.pem'), 'utf8'),
      cert: readFileSync(join(dir, 'cert.pem'), 'utf8'),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}

/** The text of every message part, joined (Anthropic and OpenAI-compatible bodies alike). */
export function promptOf(body: Record<string, unknown>): string {
  const messages = (body.messages as { content: unknown }[] | undefined) ?? [];
  return messages
    .flatMap((m) =>
      typeof m.content === 'string'
        ? [m.content]
        : Array.isArray(m.content)
          ? (m.content as { text?: string }[]).map((p) => p.text ?? '')
          : [],
    )
    .join('\n');
}

/** Anthropic: the SDK asks for a `json` tool for structured output, or plain text otherwise. */
function anthropicReply(body: Record<string, unknown>, reply: unknown, raw?: string) {
  const tools = (body.tools as { name: string }[] | undefined) ?? [];
  const content =
    raw === undefined && tools.some((t) => t.name === 'json')
      ? [{ type: 'tool_use', id: 'toolu_stub', name: 'json', input: reply }]
      : [{ type: 'text', text: raw ?? JSON.stringify(reply) }];
  return {
    id: 'msg_stub',
    type: 'message',
    role: 'assistant',
    model: String(body.model ?? 'stub'),
    content,
    stop_reason: content[0]?.type === 'tool_use' ? 'tool_use' : 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 11, output_tokens: 7 },
  };
}

function openAiReply(body: Record<string, unknown>, reply: unknown, raw?: string) {
  return {
    id: 'chatcmpl-stub',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: String(body.model ?? 'stub'),
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: raw ?? JSON.stringify(reply) },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
  };
}

export async function startStubProvider(options: { tls?: string } = {}): Promise<StubProvider> {
  const tls = options.tls ? selfSignedFor(options.tls) : undefined;
  const open = new Set<ServerResponse>();
  const stub: Omit<StubProvider, 'url' | 'port' | 'close'> & { ca?: string } = {
    mode: 'ok',
    reply: { answer: 'stub reply' },
    delayMs: 0,
    requests: [],
    ...(tls ? { ca: tls.cert } : {}),
  };

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const body = await readBody(req);
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    const apiKey = req.headers['x-api-key'];
    stub.requests.push({
      method: req.method ?? 'GET',
      path,
      authorization: req.headers.authorization,
      apiKey: typeof apiKey === 'string' ? apiKey : undefined,
      host: req.headers.host,
      body,
    });
    const anthropic = path.endsWith('/messages');
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const error = (status: number, message: string) =>
      send(status, { error: { type: 'stub_error', message } });
    switch (stub.mode) {
      case '401':
        return error(401, 'invalid key test-key-not-real-echoed');
      case '404':
        return error(404, 'model not found');
      case '429':
        return error(429, 'rate limited');
      case '500':
        return error(500, 'stub failure with test-key-not-real-echoed');
      case 'redirect':
        res.writeHead(307, { location: 'http://169.254.169.254/latest/meta-data' });
        return res.end();
      case 'stall':
        // Headers and part of a body, then nothing: the caller's deadline must cut it off.
        open.add(res);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.write('{"id":"stalled",');
        return;
      case 'oversize': {
        const raw = `"${'x'.repeat(OVERSIZE)}"`;
        return send(
          200,
          anthropic ? anthropicReply(body, null, raw) : openAiReply(body, null, raw),
        );
      }
      case 'invalid-json':
        return send(
          200,
          anthropic
            ? anthropicReply(body, null, 'not json at all')
            : openAiReply(body, null, 'not json at all'),
        );
      case 'slow':
        open.add(res);
        await new Promise((r) => setTimeout(r, stub.delayMs));
        open.delete(res);
        if (res.destroyed) return;
        break;
      case 'ok': {
        const wait = stub.delayFor?.(promptOf(body)) ?? 0;
        if (wait > 0) {
          open.add(res);
          await new Promise((r) => setTimeout(r, wait));
          open.delete(res);
          if (res.destroyed) return;
        }
        break;
      }
    }
    const reply = stub.respond ? stub.respond(promptOf(body)) : stub.reply;
    return send(200, anthropic ? anthropicReply(body, reply) : openAiReply(body, reply));
  };

  const server = tls
    ? createHttps({ key: tls.key, cert: tls.cert }, (q, s) => void handler(q, s))
    : createHttp((q, s) => void handler(q, s));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return Object.assign(stub, {
    url: tls ? `https://${options.tls}:${port}` : `http://127.0.0.1:${port}`,
    port,
    async close() {
      for (const res of open) res.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  });
}

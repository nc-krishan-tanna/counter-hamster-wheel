/**
 * U9 end-to-end check (code-generation plan Step 25; cicd-pipeline.md), against the running
 * containers through Caddy, with the same command shape as the U8 file (E2E_BASE_HOSTS=<A host>,<B
 * host>, E2E_CA_FILE, the SEED_* variables). The stack in CI has no model provider, so this proves
 * the wiring that needs no model: new content reaches the worker's extraction pools, its run waits
 * with reason `not-configured` (an `unavailable` reason), an Admin sees it in the extraction status
 * and a Contributor gets 403, the source text stays held for the waiting run, and `/alerts` lists
 * the U9 lines. The model path is covered by the integration tests with the model stand-in.
 * Self-hosted shape only for the database and `/alerts` reads (they go through `docker compose`).
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { beforeAll, describe, expect, it } from 'vitest';
import { seedEmail } from '../db/src/seed.ts';

const [hostA] = (process.env.E2E_BASE_HOSTS ?? '').split(',').map((h) => h.trim());
const port = Number(process.env.E2E_PORT || 443);
const ca = process.env.E2E_CA_FILE ? readFileSync(process.env.E2E_CA_FILE) : undefined;
const hosted = process.env.E2E_SHAPE === 'hosted';
const run = randomUUID().slice(0, 8);
const pdf = readFileSync(new URL('../test/fixtures/u8/sample.pdf', import.meta.url));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const seed = (address: string, name: string) => {
  const key = `SEED_${address.toUpperCase().replace(/-/g, '_')}_${name}`;
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set`);
  return value;
};

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  text(): string;
  json(): any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** One request to a URL; `*.localhost` names connect to 127.0.0.1 with the right TLS name. */
function fetchUrl(
  url: string,
  o: { method?: string; headers?: Record<string, string>; payload?: Buffer | string } = {},
): Promise<Reply> {
  const u = new URL(url);
  const tls = u.protocol === 'https:';
  const connect =
    process.env.E2E_CONNECT_HOST ?? (u.hostname.endsWith('.localhost') ? '127.0.0.1' : u.hostname);
  const method = o.method ?? 'GET';
  const options = {
    host: connect,
    port: u.port ? Number(u.port) : tls ? 443 : 80,
    method,
    path: `${u.pathname}${u.search}`,
    headers: { host: u.host, ...o.headers },
    ...(tls ? { servername: u.hostname, ca } : {}),
  };
  return new Promise((resolve, reject) => {
    const req = (tls ? httpsRequest : httpRequest)(options, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body,
          text: () => body.toString('utf8'),
          json: () => JSON.parse(body.toString('utf8')),
        });
      });
    });
    req.on('error', reject);
    req.setTimeout(10_000, () => req.destroy(new Error(`timeout: ${method} ${url}`)));
    if (o.payload !== undefined) req.write(o.payload);
    req.end();
  });
}

const authority = (host: string) => `${host}${port === 443 ? '' : `:${port}`}`;

function call(
  path: string,
  o: {
    method?: string;
    cookie?: string;
    body?: unknown;
    payload?: Buffer;
    headers?: Record<string, string>;
  } = {},
): Promise<Reply> {
  const method = o.method ?? 'GET';
  const headers: Record<string, string> = { accept: 'application/json', ...o.headers };
  if (o.cookie) headers.cookie = o.cookie;
  if (method !== 'GET') headers.origin = `https://${authority(hostA!)}`;
  let payload: Buffer | string | undefined = o.payload;
  if (o.body !== undefined) {
    payload = JSON.stringify(o.body);
    headers['content-type'] = 'application/json';
  }
  return fetchUrl(`https://${authority(hostA!)}${path}`, {
    method,
    headers,
    ...(payload !== undefined ? { payload } : {}),
  });
}

const cookiesOf = (r: Reply) =>
  ([] as string[])
    .concat(r.headers['set-cookie'] ?? [])
    .map((c) => c.split(';')[0])
    .join('; ');

/** A multipart body with one `file` part, as a browser sends `POST /v1/uploads`. */
function multipart(filename: string, bytes: Buffer) {
  const boundary = `----u9-e2e-${randomUUID()}`;
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
        `Content-Type: application/pdf\r\n\r\n`,
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { payload, contentType: `multipart/form-data; boundary=${boundary}` };
}

/** Polls `read` until `done` holds, or fails after `seconds` with the last value. */
async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, seconds = 60) {
  const end = Date.now() + seconds * 1000;
  let last = await read();
  while (!done(last)) {
    if (Date.now() > end) throw new Error(`gave up waiting: ${JSON.stringify(last)}`);
    await new Promise((r) => setTimeout(r, 1000));
    last = await read();
  }
  return last;
}

/** One value from the stack's database (self-hosted shape). */
const psql = (query: string) =>
  execFileSync(
    'docker',
    ['compose', 'exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', 'ce', '-tAc', query],
    { encoding: 'utf8' },
  ).trim();

describe('U9: extraction through the containers', () => {
  if (!hostA) throw new Error('E2E_BASE_HOSTS must name two hosts: <A>,<B>');
  const orgA = hostA.split('.')[0]!;
  let owner: string;
  let contributor: string;
  let docId: string;

  const signIn = async (who: 'owner' | 'contributor') => {
    const res = await call('/api/auth/sign-in/email', {
      method: 'POST',
      body: { email: seedEmail(who, orgA), password: seed(orgA, `${who.toUpperCase()}_PASSWORD`) },
    });
    expect(res.status, res.text()).toBe(200);
    return cookiesOf(res);
  };

  beforeAll(async () => {
    owner = await signIn('owner');
    contributor = await signIn('contributor');
    // New content: an Admin's upload publishes `content.changed` for the worker (C3).
    const body = multipart(`u9-e2e-${run}.pdf`, pdf);
    const res = await call('/v1/uploads', {
      method: 'POST',
      cookie: owner,
      payload: body.payload,
      headers: { 'content-type': body.contentType, 'idempotency-key': randomUUID() },
    });
    expect(res.status, res.text()).toBe(202);
    docId = res.json().sourceDocumentId;
    expect(docId).toMatch(UUID);
  });

  it('with no model set up, an Admin sees the run waiting in the extraction status', async () => {
    const status = await until(
      async () => (await call('/v1/settings/ai/extraction-status', { cookie: owner })).json(),
      (s: { waiting: { reason: string; count: number }[] }) =>
        s.waiting.some((w) => w.reason === 'not-configured' && w.count > 0),
      120,
    );
    expect(status).toMatchObject({ dailyPassageCap: expect.any(Number) });
  });

  it('a Contributor gets 403 on the extraction status and settings', async () => {
    for (const path of ['/v1/settings/ai/extraction-status', '/v1/settings/ai/extraction'])
      expect((await call(path, { cookie: contributor })).status, path).toBe(403);
  });

  it.skipIf(hosted)(
    'the run waits as not-configured and the text stays held from the purge',
    async () => {
      // The status check above can pass on an earlier test's upload, so wait for this upload's own run.
      const row = await until(
        async () =>
          psql(
            `SELECT r.status || ':' || coalesce(r.last_defer_reason, '') || ':' || (v.text_ref IS NOT NULL)
             FROM extraction_runs r
             JOIN source_documents d ON d.source_document_id = r.source_document_id
             JOIN source_document_versions v
               ON v.source_document_id = d.source_document_id AND v.content_hash = r.content_hash
            WHERE r.source_document_id = '${docId}'`,
          ),
        (v) => v === 'waiting:not-configured:true',
        120,
      );
      expect(row).toBe('waiting:not-configured:true');
    },
    130_000,
  );

  it.skipIf(hosted)('/alerts lists the U9 lines', () => {
    const report = execFileSync(
      'docker',
      [
        'compose',
        'exec',
        '-T',
        'api',
        'node',
        '-e',
        "fetch('http://127.0.0.1:3000/alerts').then(async (r) => process.stdout.write(await r.text()))",
      ],
      { encoding: 'utf8' },
    );
    for (const line of [
      /^extraction_slow P2 (ok|firing) /m,
      /^extraction_in_unit_slow P2 (ok|firing) /m,
      /^extraction_deferring P2 (ok|firing) /m,
      /^extraction_failing P2 (ok|firing) /m,
      /^extraction_stuck P3 (ok|firing) /m,
    ])
      expect(report).toMatch(line);
  });
});

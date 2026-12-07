/**
 * U8 end-to-end check (code-generation plan Step 36; cicd-pipeline.md), against the running
 * containers through Caddy, with the same command shape as W7 (E2E_BASE_HOSTS=<A host>,<B host>,
 * E2E_CA_FILE and the SEED_* variables of the stack). The stack runs with
 * INGESTION_TEST_CONNECTOR=true so the `test-fixture` connector kind is registered.
 *
 * Both shapes: an Admin uploads a small PDF, it becomes an active source document, and the
 * Admin's raw link downloads the same bytes from the object store's public address; a Reader's
 * upload is refused; a test connection with an expired token shows as failed while another keeps
 * syncing.
 * Self-hosted shape only (E2E_SHAPE unset or `self-hosted`): the link goes through Caddy's
 * `files.` site, which refuses an unsigned request with 403, and the upload's `content.changed`
 * job is queued (read from the `postgres` container). Hosted shape (E2E_SHAPE=hosted): the link
 * points at the Garage stand-in published on the CI network.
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
  const boundary = `----u8-e2e-${randomUUID()}`;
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

describe('U8: ingestion through the containers', () => {
  if (!hostA) throw new Error('E2E_BASE_HOSTS must name two hosts: <A>,<B>');
  const orgA = hostA.split('.')[0]!;
  let owner: string;
  let contributor: string;
  let contributorId: string;
  let uploadId: string;

  const signIn = async (who: 'owner' | 'contributor') => {
    const res = await call('/api/auth/sign-in/email', {
      method: 'POST',
      body: { email: seedEmail(who, orgA), password: seed(orgA, `${who.toUpperCase()}_PASSWORD`) },
    });
    expect(res.status, res.text()).toBe(200);
    return cookiesOf(res);
  };
  const upload = (cookie: string) => {
    const body = multipart(`u8-e2e-${run}.pdf`, pdf);
    return call('/v1/uploads', {
      method: 'POST',
      cookie,
      payload: body.payload,
      headers: { 'content-type': body.contentType, 'idempotency-key': randomUUID() },
    });
  };
  const setRole = (role: string) =>
    call(`/v1/users/${contributorId}`, { method: 'PATCH', cookie: owner, body: { role } });

  beforeAll(async () => {
    owner = await signIn('owner');
    contributor = await signIn('contributor');
    contributorId = (await call('/v1/me', { cookie: contributor })).json().id;
  });

  it('an Admin’s PDF upload becomes an active source document', async () => {
    const res = await upload(owner);
    expect(res.status, res.text()).toBe(202);
    uploadId = res.json().sourceDocumentId;
    expect(uploadId).toMatch(UUID);
    const done = await until(
      async () => (await call(`/v1/uploads/${uploadId}`, { cookie: owner })).json(),
      (s: { status: string }) => s.status !== 'processing',
    );
    expect(done).toMatchObject({ status: 'active', unreadableReason: null });
    const doc = await call(`/v1/source-documents/${uploadId}`, { cookie: owner });
    expect(doc.status, doc.text()).toBe(200);
  });

  it('the Admin’s raw link downloads the same bytes from the object store', async () => {
    const res = await call(`/v1/source-documents/${uploadId}/raw`, { cookie: owner });
    expect(res.status, res.text()).toBe(200);
    const { url } = res.json() as { url: string };
    if (!hosted) expect(new URL(url).hostname.startsWith('files.')).toBe(true);
    const file = await fetchUrl(url);
    expect(file.status, file.text().slice(0, 300)).toBe(200);
    expect(file.body.equals(pdf)).toBe(true);
  });

  it.skipIf(hosted)('the files site refuses an unsigned request', async () => {
    const res = await call(`/v1/source-documents/${uploadId}/raw`, { cookie: owner });
    const signed = new URL((res.json() as { url: string }).url);
    const unsigned = await fetchUrl(`${signed.origin}${signed.pathname}`);
    expect(unsigned.status).toBe(403);
    const put = await fetchUrl(signed.toString(), { method: 'PUT', payload: 'x' });
    expect(put.status).toBe(403);
  });

  it.skipIf(hosted)('the upload’s content.changed job is queued', () => {
    expect(uploadId).toMatch(UUID);
    const count = execFileSync(
      'docker',
      [
        'compose',
        'exec',
        '-T',
        'postgres',
        'psql',
        '-U',
        'postgres',
        '-d',
        'ce',
        '-tAc',
        `SELECT count(*) FROM pgboss.job WHERE name = 'content.changed' AND data::text LIKE '%${uploadId}%'`,
      ],
      { encoding: 'utf8' },
    );
    expect(Number(count.trim())).toBe(1);
  });

  it('a Reader’s upload is refused', async () => {
    expect((await setRole('Reader')).status).toBe(200);
    try {
      const res = await upload(contributor);
      expect(res.status, res.text()).toBe(403);
    } finally {
      expect((await setRole('Contributor')).status).toBe(200);
    }
  });

  it('a connection with an expired token shows as failed while another keeps syncing', async () => {
    const connect = async (token: string) => {
      const created = await call('/v1/connections', {
        method: 'POST',
        cookie: owner,
        body: {
          kindId: 'test-fixture',
          displayName: `U8 e2e ${token}`,
          credentials: { token },
        },
      });
      expect(created.status, created.text()).toBe(201);
      const id = created.json().connection.connectionId as string;
      const scoped = await call(`/v1/connections/${id}`, {
        method: 'PATCH',
        cookie: owner,
        body: { scopes: ['folder-1'] },
      });
      expect(scoped.status, scoped.text()).toBe(200);
      return id;
    };
    const good = await connect(`e2e-${run}`);
    const expired = await connect(`expired-e2e-${run}`);
    type View = { connectionId: string; health: string; lastSyncAt: string | null };
    const list = async () =>
      (await call('/v1/connections', { cookie: owner })).json().connections as View[];
    const settled = await until(list, (cs) => {
      const g = cs.find((c) => c.connectionId === good);
      const e = cs.find((c) => c.connectionId === expired);
      return g?.health === 'ok' && e?.health === 'failed';
    });
    expect(settled.find((c) => c.connectionId === good)?.lastSyncAt).not.toBeNull();
    // Sync now on the good one is still accepted: the failed one does not hold it back.
    const again = await call(`/v1/connections/${good}/sync`, { method: 'POST', cookie: owner });
    expect(again.status, again.text()).toBe(202);
    for (const id of [good, expired])
      expect(
        (await call(`/v1/connections/${id}`, { method: 'DELETE', cookie: owner })).status,
      ).toBe(204);
  });
});
